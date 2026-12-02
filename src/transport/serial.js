'use strict';

const { FrameTransport, TimeoutError } = require('./base');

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

/**
 * Serial transport: one open port, request/reply pacing inherited from
 * FrameTransport.
 */
class SerialTransport extends FrameTransport {
  constructor({ path, baudRate = 115200, timeout, retries, logger } = {}) {
    super({ timeout, retries, logger });
    this.path = path;
    this.baudRate = baudRate;
    this.port = null;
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

    this.port.on('data', (chunk) => this._onData(chunk));
    this.port.on('error', (err) => this.emit('error', err));
    this.port.on('close', () => this.emit('close'));

    await new Promise((resolve) => this.port.flush(() => resolve()));
    this.parser.reset();
    this.closing = false;
    this.opened = true;
    return this;
  }

  _write(frame, callback) {
    this.port.write(frame, callback);
  }

  async _closeHandle() {
    if (this.port && this.port.isOpen) {
      await new Promise((resolve) => this.port.close(() => resolve()));
    }
    this.port = null;
  }
}

module.exports = { SerialTransport, TimeoutError, NOVASTAR_USB };
