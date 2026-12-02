'use strict';

const { EventEmitter } = require('node:events');
const { encodeRequest, FrameParser } = require('../protocol');

let SerialPortCtor = null;

function loadSerialPort() {
  if (!SerialPortCtor) {
    // Lazy so the protocol/device core can be imported (and unit-tested)
    // on machines without the native binding.
    // eslint-disable-next-line global-require
    SerialPortCtor = require('serialport').SerialPort;
  }
  return SerialPortCtor;
}

/** CP210x USB-UART bridge used by NovaStar MCTRL sending cards. */
const NOVASTAR_USB = { vendorId: '10c4', productId: 'ea60' };

class TimeoutError extends Error {
  constructor(message, request) {
    super(message);
    this.name = 'NovastarTimeoutError';
    this.code = 'NOVASTAR_TIMEOUT';
    this.request = request;
  }
}

/**
 * Serial transport: one open port, one in-flight request at a time
 * (the sending card expects request/reply pacing), automatic retries.
 */
class SerialTransport extends EventEmitter {
  constructor({
    path,
    baudRate = 115200,
    timeout = 800,
    retries = 1,
    logger = null,
  } = {}) {
    super();
    this.path = path;
    this.baudRate = baudRate;
    this.timeout = timeout;
    this.retries = retries;
    this.logger = logger;

    this.port = null;
    this.parser = new FrameParser();
    this.pending = new Map();
    this.serial = 0;
    this.queue = Promise.resolve();
    this.closing = false;
  }

  static async listPorts() {
    const { SerialPort } = require('serialport');
    return SerialPort.list();
  }

  /** Return the first CP210x port that looks like a NovaStar sending card. */
  static async findNovastarPort() {
    const ports = await SerialTransport.listPorts();
    const match = ports.find(
      (p) =>
        String(p.vendorId || '').toLowerCase() === NOVASTAR_USB.vendorId &&
        String(p.productId || '').toLowerCase() === NOVASTAR_USB.productId,
    );
    if (match) return match.path;

    const byPath = ports.find((p) => /tty(USB|ACM)\d+$/.test(p.path || ''));
    if (byPath) return byPath.path;

    throw new Error(
      'No NovaStar sending card found. Is the CP210x (10c4:ea60) plugged in and is the user in the dialout group?',
    );
  }

  async open() {
    if (this.port) return this;
    const SerialPort = loadSerialPort();
    if (!this.path) this.path = await SerialTransport.findNovastarPort();

    this.port = new SerialPort({
      path: this.path,
      baudRate: this.baudRate,
      dataBits: 8,
      stopBits: 1,
      parity: 'none',
      autoOpen: false,
    });

    // With autoOpen:false the constructor callback is never invoked, so open
    // explicitly (otherwise the promise would hang forever).
    await new Promise((resolve, reject) => {
      this.port.open((err) => (err ? reject(err) : resolve()));
    });

    this.port.on('data', (chunk) => this.#onData(chunk));
    this.port.on('error', (err) => this.#onError(err));
    this.port.on('close', () => this.emit('close'));

    await new Promise((resolve) => this.port.flush(() => resolve()));
    this.parser.reset();
    return this;
  }

  async close() {
    this.closing = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('transport closed'));
    }
    this.pending.clear();
    if (this.port && this.port.isOpen) {
      await new Promise((resolve) => this.port.close(() => resolve()));
    }
    this.port = null;
  }

  /**
   * Serialise + send one request and wait for its reply.
   * @param {object} request see protocol.encodeRequest
   * @returns {Promise<object>} decoded reply frame
   */
  transact(request, { timeout, retries } = {}) {
    const run = () => this.#run(request, timeout, retries);
    // keep the chain alive after failures
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #run(request, timeout, retries) {
    const attempts = 1 + (retries ?? this.retries);
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await this.#once(request, timeout ?? this.timeout);
      } catch (err) {
        lastError = err;
        if (this.closing) break;
      }
    }
    throw lastError;
  }

  #once(request, timeout) {
    return new Promise((resolve, reject) => {
      if (!this.port || !this.port.isOpen) {
        reject(new Error('serial port is not open'));
        return;
      }

      this.serial = (this.serial + 1) & 0xff;
      const serial = this.serial;
      const frame = encodeRequest({ ...request, serial });

      const timer = setTimeout(() => {
        this.pending.delete(serial);
        reject(new TimeoutError(`no reply to ${request.tag || 'request'} (serial ${serial})`, request));
      }, timeout);

      this.pending.set(serial, { resolve, reject, timer, request });

      this.port.write(frame, (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(serial);
        reject(err);
      });
    });
  }

  #onData(chunk) {
    let frames;
    try {
      frames = this.parser.push(chunk);
    } catch (err) {
      this.emit('error', err);
      return;
    }

    for (const frame of frames) {
      const waiter = this.pending.get(frame.serial);
      if (!waiter) continue; // late reply to a timed-out request
      this.pending.delete(frame.serial);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    }
  }

  #onError(err) {
    this.emit('error', err);
  }
}

module.exports = { SerialTransport, TimeoutError, NOVASTAR_USB };
