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
 * High-level API for one sending card (MCTRL300/600/...).
 *
 * Addressing reminder: brightness and every other display register live on the
 * *receiving* card, so reads need a real (port, index). Broadcast (0xFF/0xFFFF)
 * works for writes but is rejected for reads (ack 0x05).
 */
class NovastarDevice {
  constructor(transport, { ports = 2, logger = null, model = 'unknown' } = {}) {
    this.transport = transport;
    this.ports = ports;
    this.logger = logger;
    this.model = model;
    this.info = { model, modelId: null, serial: null, baudRate: null };
  }

  /**
   * Open a device: find the port, try likely baud rates, verify a reply.
   * @param {object} [opts]
   * @param {string} [opts.path] serial path; auto-detected when omitted
   * @param {number} [opts.baudRate] force a baud rate
   * @param {number} [opts.ports=2]
   * @param {string} [opts.model]
   */
  static async open({ path, baudRate, ports = 2, model = undefined, timeout, logger = null } = {}) {
    // eslint-disable-next-line global-require
    const { SerialTransport } = require('./transport/serial');
    const candidates = baudRate ? [baudRate] : [115200, 1048576, 1000000, 921600];
    const resolvedPath = path || (await SerialTransport.findNovastarPort());

    let lastError;
    for (const baud of candidates) {
      const transport = new SerialTransport({ path: resolvedPath, baudRate: baud, timeout, logger });
      try {
        await transport.open();
        const device = new NovastarDevice(transport, { ports, logger, model: model || 'unknown' });
        await device.probe();
        device.info.baudRate = baud;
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
    const out = { model: this.model, modelId: null, serial: null };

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

    this.info = { ...this.info, ...out };
    return out;
  }

  async getScreenSize() {
    const width = await this.read(Registers.SCREEN_WIDTH, 2, { deviceType: DeviceType.SenderCard });
    const height = await this.read(Registers.SCREEN_HEIGHT, 2, { deviceType: DeviceType.SenderCard });
    return { width: width.readUInt16LE(0), height: height.readUInt16LE(0) };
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
    status.screen = (await attempt('screen', () => this.getScreenSize())) || {};
    status.brightness = await attempt('brightness', () => this.getBrightness());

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
      }
      status.ports.push(card);
    }

    status.ok = status.errors.length === 0;
    return status;
  }

  async close() {
    if (this.transport) await this.transport.close();
  }
}

module.exports = { NovastarDevice, NovastarError };
