'use strict';

const {
  DeviceType,
  Registers,
  TestPattern,
  BROADCAST_PORT,
  BROADCAST_INDEX,
  percentToRaw,
  rawToPercent,
  clampRaw,
} = require('./protocol');

class NovastarError extends Error {
  constructor(message, { ack, address, section } = {}) {
    super(message);
    this.name = 'NovastarError';
    this.ack = ack;
    this.address = address;
    this.section = section;
  }
}

const hex = (n) => `0x${(n >>> 0).toString(16).padStart(8, '0')}`;

/**
 * Geometry registers differ between card generations; each area starts at a
 * given port index and stores width/height/offsetX/offsetY as u16 LE at
 * base+0 / +2 / +4 / +6.
 */
const PORT_AREAS = [
  { from: 0, base: 0x02000051, stride: 9, name: 'legacy' },
  { from: 4, base: 0x020000b1, stride: 4, name: 'new' },
  { from: 8, base: 0x02000131, stride: 8, name: 'new16' },
  { from: 16, base: 0x02010241, stride: 9, name: 'new32' },
];

function portRegionAddresses(port) {
  let area = PORT_AREAS[0];
  for (const candidate of PORT_AREAS) {
    if (port >= candidate.from) area = candidate;
  }
  const base = area.base + area.stride * (port - area.from);
  return {
    name: area.name,
    width: base,
    height: base + 2,
    x: base + 4,
    y: base + 6,
  };
}

/**
 * High-level API for one sending card (MCTRL300/600/...).
 *
 * Addressing reminder: brightness and every other display register live on the
 * *receiving* card, so reads need a real (port, index). Broadcast (0xFF/0xFFFF)
 * works for writes but is rejected for reads (ack 0x05).
 */
class NovastarDevice {
  constructor(
    transport,
    { ports = 2, logger = null, model = 'unknown', pitchMm = null, orientation = null } = {},
  ) {
    this.transport = transport;
    this.ports = ports;
    this.logger = logger;
    this.model = model;
    // Pixel pitch and panel orientation are NOT stored on the sending card;
    // they come from the NovaLCT project, so they are configuration.
    this.pitchMm = pitchMm;
    this.orientation = orientation;
    this.info = { model, modelId: null, serial: null, baudRate: null, transport: null };
  }

  /**
   * Open a device: find the port, try likely baud rates, verify a reply.
   * @param {object} [opts]
   * @param {string} [opts.path] serial path; auto-detected when omitted
   * @param {number} [opts.baudRate] force a baud rate
   * @param {number} [opts.ports=2]
   * @param {string} [opts.model]
   */
  static async open({
    path,
    host,
    tcpPort,
    baudRate,
    ports = 2,
    model = undefined,
    pitchMm = null,
    orientation = null,
    timeout,
    logger = null,
  } = {}) {
    const options = { ports, logger, model: model || 'unknown', pitchMm, orientation };

    // Ethernet controllers (MCTRL660, VX, ...) speak the same frames on TCP 5200.
    if (host) {
      // eslint-disable-next-line global-require
      const { TcpTransport } = require('./transport/tcp');
      const transport = new TcpTransport({ host, port: tcpPort, timeout, logger });
      await transport.open();
      const device = new NovastarDevice(transport, options);
      await device.probe();
      device.info.transport = `tcp://${host}:${transport.port}`;
      return device;
    }

    // eslint-disable-next-line global-require
    const { SerialTransport } = require('./transport/serial');
    const candidates = baudRate ? [baudRate] : [115200, 1048576, 1000000, 921600];
    const resolvedPath = path || (await SerialTransport.findNovastarPort());

    let lastError;
    for (const baud of candidates) {
      const transport = new SerialTransport({ path: resolvedPath, baudRate: baud, timeout, logger });
      try {
        await transport.open();
        const device = new NovastarDevice(transport, options);
        await device.probe();
        device.info.baudRate = baud;
        device.info.transport = `serial://${resolvedPath}`;
        return device;
      } catch (err) {
        lastError = err;
        await transport.close().catch(() => {});
      }
    }
    throw new NovastarError(
      `No NovaStar device answered on ${resolvedPath} (tried ${candidates.join(', ')} baud). ` +
        `Last error: ${lastError && lastError.message}`,
    );
  }

  /** Verify the link by reading brightness from the first receiving card. */
  async probe({ port = 0, index = 0 } = {}) {
    const frame = await this.transport.transact(
      {
        deviceType: DeviceType.ReceivingCard,
        port,
        rcvIndex: index,
        address: Registers.BRIGHTNESS,
        readLength: 1,
        tag: 'probe',
      },
      { timeout: 700, retries: 0 },
    );
    if (frame.ack !== 0 || !frame.data.length) {
      throw new NovastarError(`probe failed (ack ${frame.ackName})`, { ack: frame.ack });
    }
    return frame.data[0];
  }

  // ---------------------------------------------------------------- low level

  /** Raw request; resolves with the reply frame whatever its ack. */
  async request(fields, options) {
    const frame = await this.transport.transact(fields, options);
    if (this.logger && frame.crcOk === false) {
      this.logger.warn?.(`NovaStar: bad CRC on reply to ${fields.tag || hex(fields.address)}`);
    }
    return frame;
  }

  /** Read `length` bytes; throws when the card refuses (ack != 0). */
  async read(address, length, opts = {}) {
    const {
      deviceType = DeviceType.ReceivingCard,
      port = 0,
      index = 0,
      ...rest
    } = opts;

    // The protocol carries at most 256 bytes per frame; larger reads are
    // several consecutive requests (what the NovaStar SDK does too).
    if (length > 256) {
      const chunks = [];
      for (let offset = 0; offset < length; offset += 256) {
        const size = Math.min(256, length - offset);
        chunks.push(await this.read(address + offset, size, opts));
      }
      return Buffer.concat(chunks);
    }
    const frame = await this.request(
      { deviceType, port, rcvIndex: index, address, readLength: length, tag: `read ${hex(address)}` },
      rest,
    );
    if (frame.ack !== 0) {
      throw new NovastarError(
        `read ${hex(address)} failed: ${frame.ackName}`,
        { ack: frame.ack, address },
      );
    }
    return frame.data;
  }

  /** Write bytes; `broadcast` aims at every card (port 0xFF, index 0xFFFF). */
  async write(address, data, opts = {}) {
    const {
      deviceType = DeviceType.ReceivingCard,
      port = 0,
      index = 0,
      broadcast = false,
      ...rest
    } = opts;
    const frame = await this.request(
      {
        deviceType,
        port: broadcast ? BROADCAST_PORT : port,
        rcvIndex: broadcast ? BROADCAST_INDEX : index,
        address,
        data: Buffer.from(data),
        tag: `write ${hex(address)}`,
      },
      rest,
    );
    if (frame.ack !== 0) {
      throw new NovastarError(
        `write ${hex(address)} failed: ${frame.ackName}`,
        { ack: frame.ack, address },
      );
    }
    return frame;
  }

  // -------------------------------------------------------------------- reads

  async getControllerInfo() {
    const out = {
      model: this.model,
      modelId: null,
      serial: null,
      transport: this.info.transport,
    };

    try {
      const id = await this.read(Registers.CONTROLLER_MODEL_ID, 2, { deviceType: DeviceType.SenderCard });
      out.modelId = id.readUInt16LE(0);
    } catch {
      /* not all cards expose it */
    }

    try {
      const sn = await this.read(Registers.CONTROLLER_SERIAL, 8, { deviceType: DeviceType.SenderCard });
      out.serial = sn.toString('hex');
    } catch {
      /* ignore */
    }

    try {
      const versions = await this.getVersionInfo();
      if (versions.model) out.model = versions.model;
      if (versions.mcu) out.mcu = { date: versions.mcu.date, version: versions.mcu.version };
      if (versions.fpga) out.fpga = { date: versions.fpga.date, version: versions.fpga.version };
    } catch {
      /* version blocks are optional */
    }

    this.info = { ...this.info, ...out };
    return out;
  }

  /**
   * Model + firmware from the MCU/FPGA program info blocks. Cached: these
   * never change at runtime, so status polling should not re-read them.
   */
  async getVersionInfo() {
    if (this._versions) return this._versions;

    const parse = (buf) => {
      const text = [...buf]
        .map((c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : '\n'))
        .join('')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
        .join(' ');
      const m = text.match(/(\d{4}\.\d{2}\.\d{2})\s+([A-Za-z0-9_+.-]+)\s+V?([0-9][0-9A-Za-z.]*)/);
      return m ? { date: m[1], model: m[2], version: m[3], text } : { text };
    };

    const out = {};
    try {
      out.mcu = parse(await this.read(Registers.MCU_PROGRAM_INFO, 128, { deviceType: DeviceType.SenderCard }));
    } catch (err) {
      out.mcuError = err.message;
    }
    try {
      out.fpga = parse(await this.read(Registers.FPGA_PROGRAM_INFO, 128, { deviceType: DeviceType.SenderCard }));
    } catch (err) {
      out.fpgaError = err.message;
    }
    out.model = (out.mcu && out.mcu.model) || (out.fpga && out.fpga.model) || null;

    this._versions = out;
    return out;
  }

  /** Number of cards the sender has configured on a port (u16). */
  async getCardCount(port = 0) {
    const data = await this.read(Registers.CARD_COUNT_BASE + port * 32, 2, {
      deviceType: DeviceType.SenderCard,
    });
    return data.readUInt16LE(0);
  }

  /** Cabinet identity block, hex (opaque, mostly a serial for asset tracking). */
  async getCabinetId(port = 0, index = 0) {
    const data = await this.read(Registers.CABINET_ID, 67, { port, index });
    return { hex: data.toString('hex'), text: data.toString('latin1').replace(/[^ -~]/g, '.').slice(0, 32) };
  }

  /**
   * Dead-pixel / point-detection table size. This is the capacity of the
   * correction table, not a live defect count — the MCTRL300 has no scan.
   */
  async getPointTable(port = 0, index = 0) {
    const data = await this.read(Registers.POINT_TABLE_SIZE, 2, { port, index });
    return { size: data.readUInt16LE(0), liveDetection: false };
  }

  /** Hardware auto-brightness: the sender drives brightness from its sensor. */
  async getAutoBrightness() {
    const data = await this.read(Registers.AUTO_BRIGHTNESS, 1, { deviceType: DeviceType.SenderCard });
    return { raw: data[0], enabled: data[0] === 125 };
  }

  async setAutoBrightness(enabled) {
    await this.write(Registers.AUTO_BRIGHTNESS, [enabled ? 125 : 255], {
      deviceType: DeviceType.SenderCard,
    });
    return { enabled: Boolean(enabled) };
  }

  /** Per-channel gain (what NovaLCT writes after a brightness change). */
  async getColorGains(port = 0, index = 0) {
    const data = await this.read(Registers.COLOR_GAINS, 4, { port, index });
    return { red: data[0], green: data[1], blue: data[2], pad: data[3], raw: data.toString('hex') };
  }

  async setColorGains({ red, green, blue }, { port = 0, index = 0 } = {}) {
    const bytes = [red, green, blue, 0].map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))));
    await this.write(Registers.COLOR_GAINS, bytes, { port, index });
    return { red: bytes[0], green: bytes[1], blue: bytes[2] };
  }

  /** Currently recalled preset (1..26). */
  async getPreset() {
    const data = await this.read(Registers.PRESET, 1, { deviceType: DeviceType.SenderCard });
    return { preset: data[0] };
  }

  /** Recall a preset. Changes the whole screen configuration — use with care. */
  async setPreset(value) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 26) {
      throw new TypeError(`invalid preset: ${value} (1..26)`);
    }
    await this.write(Registers.PRESET, [n], { deviceType: DeviceType.SenderCard });
    return { preset: n };
  }

  /** Input signal status (DVI/HDMI present). */
  async getInputStatus() {
    const data = await this.read(Registers.INPUT_STATUS, 1, { deviceType: DeviceType.SenderCard });
    return { raw: data[0], signal: data[0] !== 0 };
  }

  /** Cheap single-byte scan-mode read (see getCardConfig for the rest). */
  async getCardScanMode(port = 0, index = 0) {
    const [value] = await this.read(Registers.SCAN_MODE, 1, { port, index });
    return { scanMode: value, scanLabel: value === 1 ? '1/1 (static)' : `1/${value}` };
  }

  async getScreenSize() {
    const width = await this.read(Registers.SCREEN_WIDTH, 2, { deviceType: DeviceType.SenderCard });
    const height = await this.read(Registers.SCREEN_HEIGHT, 2, { deviceType: DeviceType.SenderCard });
    return { width: width.readUInt16LE(0), height: height.readUInt16LE(0) };
  }

  /**
   * Region (in pixels) that one output port drives inside the sender canvas.
   * `x`/`y` are the offset of the real LEDs inside the video frame, which is
   * what content has to be drawn at. On our cabinet this is 0,0 / 72x144.
   */
  async getScreenRegion(port = 0) {
    const area = portRegionAddresses(port);
    const readU16 = async (addr) =>
      (await this.read(addr, 2, { deviceType: DeviceType.SenderCard })).readUInt16LE(0);

    const width = await readU16(area.width);
    const height = await readU16(area.height);
    const x = await readU16(area.x);
    const y = await readU16(area.y);

    const plausible = width > 0 && width <= 32767 && height > 0 && height <= 32767 && x <= 32767 && y <= 32767;
    if (!plausible) {
      throw new NovastarError(
        `implausible port region ${width}x${height}+${x}+${y} (${area.name})`,
        { section: 'screen' },
      );
    }
    return { x, y, width, height, port: port + 1, area: area.name };
  }

  /**
   * Measured screen region only: `{ x, y, width, height }` in pixels.
   * Physical units are deliberately absent — the card cannot report them.
   */
  async getScreen(port = 0) {
    let region = null;
    try {
      region = await this.getScreenRegion(port);
    } catch {
      region = null;
    }

    const size = region || (await this.getScreenSize());
    return {
      x: region ? region.x : null,
      y: region ? region.y : null,
      width: size.width,
      height: size.height,
    };
  }

  /**
   * Settings the card knows nothing about. These are ours, not status.
   */
  get config() {
    return {
      model: this.model,
      ports: this.ports,
      pitchMm: this.pitchMm,
      orientation: this.orientation,
    };
  }

  /**
   * Physical size, calculated from measured pixels × configured pitch.
   * Explicitly derived, and not part of getStatus().
   */
  async getPhysicalSize(port = 0) {
    if (!this.pitchMm) {
      throw new NovastarError('pixel pitch is not configured (pitchMm)');
    }
    const screen = await this.getScreen(port);
    return {
      widthMm: Math.round(screen.width * this.pitchMm * 10) / 10,
      heightMm: Math.round(screen.height * this.pitchMm * 10) / 10,
      pitchMm: this.pitchMm,
      source: 'derived',
    };
  }

  /**
   * Ambient light sensor on the sending card.
   * Bit 15 of the reading = sensor present/valid, low 15 bits = lux.
   */
  async getLightSensor({ trigger = true } = {}) {
    if (trigger) {
      await this.write(Registers.LIGHT_SENSOR_TRIGGER, [0x3c], {
        deviceType: DeviceType.SenderCard,
      });
    }
    const data = await this.read(Registers.LIGHT_SENSOR, 2, { deviceType: DeviceType.SenderCard });
    const raw = data.readUInt16LE(0);
    return { valid: (raw & 0x8000) !== 0, lux: raw & 0x7fff, raw };
  }

  /**
   * Receiving-card drive configuration (what NovaLCT's "Receiving Card" page
   * shows). `scanMode` is the literal scan divisor: 1 = static, 6 = 1/6.
   */
  async getCardConfig(port = 0, index = 0) {
    const out = { port: port + 1, index };

    try {
      const [scan] = await this.read(Registers.SCAN_MODE, 1, { port, index });
      out.scanMode = scan;
      out.scanLabel = scan === 1 ? '1/1 (static)' : `1/${scan}`;
    } catch (err) {
      out.scanModeError = err.message;
    }

    try {
      [out.colorInfo] = await this.read(Registers.COLOR_INFO, 1, { port, index });
    } catch (err) {
      out.colorInfoError = err.message;
    }

    try {
      [out.colorSupport] = await this.read(Registers.COLOR_SUPPORT_INFO, 1, { port, index });
    } catch (err) {
      out.colorSupportError = err.message;
    }

    try {
      out.configBlock = (
        await this.read(Registers.CONFIG_BLOCK, 256, { port, index })
      ).toString('hex');
    } catch (err) {
      out.configBlockError = err.message;
    }

    return out;
  }

  /**
   * Set the receiving card's scan mode (1 = static, N = 1/N scan).
   * This writes the live parameter; NovaLCT still has to save it to flash if
   * it should survive a power cycle.
   */
  async setScanMode(value, { port = 0, index = 0 } = {}) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 64) {
      throw new TypeError(`invalid scan mode: ${value}`);
    }
    await this.write(Registers.SCAN_MODE, [n], { port, index });
    return { scanMode: n, scanLabel: n === 1 ? '1/1 (static)' : `1/${n}` };
  }

  /**
   * Probe one output port: read the receiving card config block at index 0.
   * A port with no chain answers with ack != 0 (the MCTRL300 does exactly this).
   */
  async probePort(port) {
    const out = { port: port + 1, present: false, width: null, height: null, ack: null };
    let frame;
    try {
      frame = await this.request(
        {
          deviceType: DeviceType.ReceivingCard,
          port,
          rcvIndex: 0,
          address: Registers.CONFIG_BLOCK,
          readLength: 256,
          tag: `probe port ${port + 1}`,
        },
        { timeout: 900, retries: 0 },
      );
    } catch (err) {
      out.error = err.message;
      return out;
    }

    out.ack = frame.ack;
    if (frame.ack !== 0 || frame.data.length < 27) return out;

    const block = frame.data;
    const hasData = block.some((b) => b !== 0);
    if (!hasData) return out;

    out.present = true;
    out.width = block.readUInt16LE(23);
    out.height = block.readUInt16LE(25);
    return out;
  }

  /** Temperature / voltage / power state of one receiving card (best effort). */
  async getCardTelemetry(port, index = 0) {
    const out = { temperatureC: null, voltageV: null, powerOk: null, experimental: true };
    try {
      const block = await this.read(Registers.MONITOR_BLOCK, 82, { port, index });
      if (block.length >= 4) {
        // Layout verified numerically on an MCTRL300 (raw 0x0032 -> 25.0 C,
        // raw 0xAB -> 5.13 V). Field offsets still deserve a NovaLCT cross-check.
        out.temperatureC = block.readUInt16LE(1) / 2;
        out.voltageV = Math.round(block[3] * 0.03 * 100) / 100;
      }
      out.raw = block.toString('hex');
    } catch (err) {
      out.error = err.message;
    }

    try {
      const state = await this.read(Registers.POWER_WORK_STATE, 2, { port, index });
      out.powerOk = state.readUInt16LE(0) !== 0;
    } catch {
      /* optional */
    }
    return out;
  }

  /**
   * Brightness of the first receiving card that answers.
   * Broadcast reads are not supported by the cards, so we need a real (port,index).
   */
  async getBrightness({ port, index = 0 } = {}) {
    const candidates = port === undefined ? [...Array(this.ports).keys()] : [port];

    let lastError;
    for (const p of candidates) {
      try {
        const data = await this.read(Registers.BRIGHTNESS, 1, { port: p, index, retries: 0 });
        const raw = data[0];
        return { raw, percent: rawToPercent(raw), port: p + 1, index };
      } catch (err) {
        lastError = err;
      }
    }
    throw new NovastarError(
      `could not read brightness on any port (${lastError ? lastError.message : 'no reply'})`,
    );
  }

  // ------------------------------------------------------------------- writes

  /**
   * Set brightness.
   * @param {number|{raw:number}} value percent 0..100 (numbers are percent),
   *        or `{ raw: 0..255 }` for the hardware value.
   */
  async setBrightness(value, { broadcast = true, port = 0, index = 0 } = {}) {
    let raw;
    if (value && typeof value === 'object' && 'raw' in value) {
      raw = clampRaw(Number(value.raw));
    } else {
      const pct = Number(value);
      if (!Number.isFinite(pct)) throw new TypeError(`invalid brightness: ${value}`);
      raw = percentToRaw(pct);
    }

    await this.write(Registers.BRIGHTNESS, [raw], { broadcast, port, index });
    return { raw, percent: rawToPercent(raw) };
  }

  /**
   * Show an internal test pattern.
   *
   * The pattern register is addressed per output port with a broadcast card
   * index (this is what NovaLCT sends); `port: 0xFF` is acked but does not
   * reach the cards on an MCTRL300, so we default to real ports.
   */
  async setTestPattern(name, { port = 0, allPorts = false } = {}) {
    const key = String(name).toLowerCase();
    const code = TestPattern[key];
    if (code === undefined) {
      throw new TypeError(
        `unknown pattern "${name}". Known: ${Object.keys(TestPattern).join(', ')}`,
      );
    }
    const ports = allPorts ? [...Array(this.ports).keys()] : [port];
    for (const p of ports) {
      await this.write(Registers.TEST_PATTERN, [code], { port: p, index: BROADCAST_INDEX });
    }
    return { pattern: key, code, ports: ports.map((p) => p + 1) };
  }

  async blackout(on = true) {
    await this.write(Registers.DISPLAY_MODE, [on ? 0xff : 0x00], { broadcast: true });
    return { blackout: Boolean(on) };
  }

  async freeze(on = true) {
    await this.write(Registers.FREEZE, [on ? 0xff : 0x00], { broadcast: true });
    return { freeze: Boolean(on) };
  }

  // ------------------------------------------------------------------ summary

  /**
   * One call for the Node-RED / dashboard case: everything that answers.
   * Failures are collected in `errors` instead of rejecting the call.
   */
  async getStatus({ ports = this.ports } = {}) {
    const status = {
      ok: true,
      timestamp: new Date().toISOString(),
      controller: {},
      screen: {},
      brightness: null,
      ports: [],
      errors: [],
    };

    const attempt = async (section, fn) => {
      try {
        return await fn();
      } catch (err) {
        status.errors.push({ section, message: err.message });
        return null;
      }
    };

    status.controller = (await attempt('controller', () => this.getControllerInfo())) || {};
    if (this.info.transport) status.controller.transport = this.info.transport;
    status.screen = (await attempt('screen', () => this.getScreen())) || {};
    status.brightness = await attempt('brightness', () => this.getBrightness());
    status.light = await attempt('light', () => this.getLightSensor());
    status.autoBrightness = await attempt('autoBrightness', () => this.getAutoBrightness());
    status.input = await attempt('input', () => this.getInputStatus());
    status.preset = await attempt('preset', () => this.getPreset());

    for (let p = 0; p < ports; p++) {
      const card = await attempt(`port${p + 1}`, () => this.probePort(p));
      if (!card) continue;
      if (card.present) {
        const telemetry = await attempt(`telemetry${p + 1}`, () => this.getCardTelemetry(p));
        if (telemetry) {
          card.temperatureC = telemetry.temperatureC;
          card.voltageV = telemetry.voltageV;
          card.powerOk = telemetry.powerOk;
        }

        const scan = await attempt(`scan${p + 1}`, () => this.getCardScanMode(p));
        if (scan) {
          card.scanMode = scan.scanMode;
          card.scanLabel = scan.scanLabel;
        }

        card.count = await attempt(`count${p + 1}`, () => this.getCardCount(p));
      }
      status.ports.push(card);
    }

    status.ok = status.errors.length === 0;
    return status;
  }

  /** Alias of getStatus(): the boot-time health snapshot. */
  async getHealth(options) {
    return this.getStatus(options);
  }

  async close() {
    if (this.transport) await this.transport.close();
  }
}

module.exports = { NovastarDevice, NovastarError };
