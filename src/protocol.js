'use strict';

/**
 * NovaStar sending-card protocol (MCTRL300 / MCTRL600 family).
 *
 * Frame layout (verified against live hardware, 115200 8N1 over the CP210x
 * USB-UART bridge):
 *
 *   0..1   55 AA   request  (AA 55 = response)
 *   2      ack     0 = ok, 1 = timeout, 2/3 = CRC error, 4 = unknown command
 *   3      serial  1-byte sequence number, echoed by the device
 *   4      source  0xFE (PC)
 *   5      dest    0x00 (sending card) or 0xFF (broadcast)
 *   6      device  0x00 sending card, 0x01 receiving card, 0x02 function card
 *   7      port    output port, 0-based
 *   8..9   index   receiving-card index on that port, LE (0xFFFF = all)
 *   10     io      0x00 read, 0x01 write
 *   11     -       reserved, 0
 *   12..15 address register address, LE32
 *   16..17 length  bytes to read (read) or payload length (write), LE16
 *   18..   data    payload (write) or reply payload (response)
 *   -2..   crc     (0x5555 + sum(bytes[2 .. len-2])) & 0xFFFF, LE16
 */

const DeviceType = Object.freeze({
  SenderCard: 0x00,
  ReceivingCard: 0x01,
  FunctionCard: 0x02,
});

const IO = Object.freeze({ Read: 0x00, Write: 0x01 });

const ACK_NAMES = Object.freeze({
  0x00: 'ok',
  0x01: 'timeout',
  0x02: 'request-crc-error',
  0x03: 'response-crc-error',
  0x04: 'unknown-command',
  0xff: 'invalid',
});

const COMPUTER = 0xfe;
const BROADCAST_PORT = 0xff;
const BROADCAST_INDEX = 0xffff;

/** Fixed part of a frame: everything up to `data` plus the 2-byte checksum. */
const BASE_SIZE = 20;

const PREAMBLE = Buffer.from([0xaa, 0x55]);
const REQUEST_PREAMBLE = Buffer.from([0x55, 0xaa]);

/**
 * Register addresses.
 *
 * `verified` marks registers we have read/written successfully on a real
 * MCTRL300 (see docs/PROTOCOL.md). Unverified ones come from NovaStar's own
 * SDK address map and are kept for other models.
 */
const Registers = Object.freeze({
  // --- controller / sending card (deviceType 0) -------------------------
  CONTROLLER_MODEL_ID: 0x00000002, // verified: returns 1 on MCTRL300 (opaque id)
  CONTROLLER_SERIAL: 0x00000016, // verified: 8 bytes
  SCREEN_WIDTH: 0x02000024, // verified: 72  (configured canvas, px)
  SCREEN_HEIGHT: 0x02000026, // verified: 144
  SCREEN_REAL_WIDTH: 0x0200002c, // verified: 72

  // per-output-port region inside the sender canvas (x/y offset in px)
  PORT_WIDTH: 0x02000051, // verified: 72
  PORT_HEIGHT: 0x02000053, // verified: 144
  PORT_OFFSET_X: 0x02000055, // verified: 0
  PORT_OFFSET_Y: 0x02000057, // verified: 0

  // ambient light sensor on the sending card
  LIGHT_SENSOR: 0x0200000f, // verified: 0x8023 -> valid, 35 lx
  LIGHT_SENSOR_TRIGGER: 0x0200003f, // write 0x3c to trigger a sample

  // --- receiving card (deviceType 1) ------------------------------------
  CONFIG_BLOCK: 0x02000000, // verified: 256-byte card config block
  SCAN_MODE: 0x0200000d, // verified: 6 = 1/6 scan (1 = static)
  COLOR_INFO: 0x02000130, // verified read (0xff on this card)
  COLOR_SUPPORT_INFO: 0x02000225, // verified read (0x33 on this card)
  BRIGHTNESS: 0x02000001, // verified: 1 byte, 0..255 (255 = 100%)
  FIRMWARE_BLOCK: 0x02000008, // card data, offset 8 of CONFIG_BLOCK on MCTRL300
  TEST_PATTERN: 0x02000101, // verified write: 1 = normal, 2..9 patterns
  DISPLAY_MODE: 0x02001000, // 0x00 normal, 0xFF blackout (per Novastar doc)
  FREEZE: 0x02001002, // 0x00 unfreeze, 0xFF freeze (per Novastar doc)
  MONITOR_BLOCK: 0x0a000000, // verified: 82-byte telemetry block
  POWER_WORK_STATE: 0x14000420, // verified: 1 = powered

  // --- identity / health (sender) ---------------------------------------
  CARD_COUNT_BASE: 0x03100000, // + port*32, u16: cards configured on a port
  MCU_PROGRAM_INFO: 0x04000000, // verified: ASCII "2022.12.12 MCTRL300 V4.7.10.0.ST"
  FPGA_PROGRAM_INFO: 0x04100000, // verified: ASCII "2020.09.07 MCTRL300 V4.7.8.0"
  CABINET_ID: 0x03000680, // verified read, 67 bytes (opaque)
  AUTO_BRIGHTNESS: 0x0a000000, // 1 byte: 125 = HW auto-brightness on, 255 = off
  PRESET: 0x0a000002, // verified read: 1 = current preset; write 1..26 to recall
  INPUT_STATUS: 0x02000017, // verified read: 1 = DVI signal present

  // --- per-card tuning (receiving card) ---------------------------------
  COLOR_GAINS: 0x020001e3, // verified: 4 bytes, R G B + pad, default f0 f0 f0 00
  POINT_TABLE_SIZE: 0x0200001d, // verified: 96 on this card (dead-pixel table capacity)
});

/** Internal test patterns understood by the sending card (REG 0x02000101). */
const TestPattern = Object.freeze({
  normal: 1,
  red: 2,
  green: 3,
  blue: 4,
  white: 5,
  horizontal: 6,
  vertical: 7,
  slash: 8,
  grayscale: 9,
});

/** (0x5555 + sum(buf[start..end])) & 0xFFFF. */
function checksum(buf, start = 2, end = buf.length - 2) {
  let sum = 0x5555;
  for (let i = start; i < end; i++) sum = (sum + buf[i]) & 0xffff;
  return sum;
}

/**
 * Build a request frame.
 *
 * @param {object} req
 * @param {number} [req.deviceType=1]
 * @param {number} [req.port=0]
 * @param {number} [req.rcvIndex=0]
 * @param {number} req.address
 * @param {number} [req.readLength=0]  bytes to read (read request)
 * @param {Buffer|number[]|null} [req.data]  payload (write request)
 * @param {number} [req.serial=0]
 * @param {number} [req.destination=0]
 * @param {number} [req.source=0xFE]
 * @returns {Buffer}
 */
function encodeRequest(req) {
  const {
    deviceType = DeviceType.ReceivingCard,
    port = 0,
    rcvIndex = 0,
    address,
    readLength = 0,
    data = null,
    serial = 0,
    destination = 0x00,
    source = COMPUTER,
  } = req;

  if (!Number.isInteger(address) || address < 0) {
    throw new TypeError(`Invalid register address: ${address}`);
  }

  const isWrite = data !== null && data !== undefined;
  const payload = isWrite ? Buffer.from(data) : Buffer.alloc(0);
  const length = isWrite ? payload.length : readLength;

  const buf = Buffer.alloc(BASE_SIZE + payload.length);
  buf[0] = REQUEST_PREAMBLE[0];
  buf[1] = REQUEST_PREAMBLE[1];
  buf[2] = 0x00; // ack, always 0 in requests
  buf[3] = serial & 0xff;
  buf[4] = source & 0xff;
  buf[5] = destination & 0xff;
  buf[6] = deviceType & 0xff;
  buf[7] = port & 0xff;
  buf.writeUInt16LE(rcvIndex & 0xffff, 8);
  buf[10] = isWrite ? IO.Write : IO.Read;
  buf[11] = 0x00; // reserved
  buf.writeUInt32LE(address >>> 0, 12);
  buf.writeUInt16LE(length, 16);
  if (payload.length) payload.copy(buf, 18);
  buf.writeUInt16LE(checksum(buf, 2, buf.length - 2), buf.length - 2);
  return buf;
}

/**
 * Try to decode one frame at `offset`.
 *
 * @returns {{frame: object}|{need: number}|{error: string}}
 */
function decodeFrame(buf, offset = 0) {
  const available = buf.length - offset;
  if (available < BASE_SIZE) return { need: BASE_SIZE - available };

  const isResponse = buf[offset] === 0xaa && buf[offset + 1] === 0x55;
  const isRequest = buf[offset] === 0x55 && buf[offset + 1] === 0xaa;
  if (!isResponse && !isRequest) return { error: 'bad-header' };

  const length = buf.readUInt16LE(offset + 16);
  const total = BASE_SIZE + length;
  if (available < total) return { need: total - available };

  const start = offset;
  const end = offset + total;
  const expected = buf.readUInt16LE(end - 2);
  const actual = checksum(buf, start + 2, end - 2);

  return {
    frame: {
      direction: isResponse ? 'response' : 'request',
      ack: buf[start + 2],
      ackName: ACK_NAMES[buf[start + 2]] || `0x${buf[start + 2].toString(16)}`,
      serial: buf[start + 3],
      source: buf[start + 4],
      destination: buf[start + 5],
      deviceType: buf[start + 6],
      port: buf[start + 7],
      index: buf.readUInt16LE(start + 8),
      io: buf[start + 10],
      address: buf.readUInt32LE(start + 12),
      length,
      data: Buffer.from(buf.subarray(start + 18, end - 2)),
      crcOk: expected === actual,
      consumed: total,
    },
  };
}

/**
 * Incremental frame parser: feed it serial chunks, get frames back.
 * Handles split frames, several frames per chunk and leading noise.
 */
class FrameParser {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    const frames = [];

    for (;;) {
      const at = this.buf.indexOf(PREAMBLE);
      if (at < 0) {
        // keep a trailing 0xAA in case the 0x55 arrives in the next chunk
        if (this.buf.length && this.buf[this.buf.length - 1] === 0xaa) {
          this.buf = this.buf.subarray(this.buf.length - 1);
        } else {
          this.buf = Buffer.alloc(0);
        }
        break;
      }
      if (at > 0) this.buf = this.buf.subarray(at);

      const result = decodeFrame(this.buf);
      if (result.need) break;
      if (result.error) {
        this.buf = this.buf.subarray(1);
        continue;
      }
      frames.push(result.frame);
      this.buf = this.buf.subarray(result.frame.consumed);
    }

    return frames;
  }

  reset() {
    this.buf = Buffer.alloc(0);
  }
}

const clampRaw = (v) => Math.max(0, Math.min(255, Math.round(v)));
const percentToRaw = (pct) => clampRaw((pct / 100) * 255);
const rawToPercent = (raw) => Math.round((raw / 255) * 100 * 10) / 10;

module.exports = {
  DeviceType,
  IO,
  ACK_NAMES,
  COMPUTER,
  BROADCAST_PORT,
  BROADCAST_INDEX,
  BASE_SIZE,
  Registers,
  TestPattern,
  checksum,
  encodeRequest,
  decodeFrame,
  FrameParser,
  percentToRaw,
  rawToPercent,
  clampRaw,
};
