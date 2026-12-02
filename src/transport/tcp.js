'use strict';

const net = require('node:net');
const { FrameTransport } = require('./base');

const DEFAULT_PORT = 5200;

/**
 * TCP transport for controllers with an Ethernet port (MCTRL660, VX, ...).
 * Same framing and addressing as the serial link; the card listens on 5200.
 */
class TcpTransport extends FrameTransport {
  constructor({ host, port = DEFAULT_PORT, timeout = 1200, retries, logger } = {}) {
    super({ timeout, retries, logger });
    this.host = host;
    this.port = port;
    this.socket = null;
  }

  async open() {
    if (this.socket && !this.socket.destroyed) return this;
    if (!this.host) throw new Error('TCP transport needs a host');

    await new Promise((resolve, reject) => {
      this.socket = net.createConnection({ host: this.host, port: this.port });
      const onError = (err) => {
        this.socket.removeListener('connect', onConnect);
        reject(err);
      };
      const onConnect = () => {
        this.socket.removeListener('error', onError);
        resolve();
      };
      this.socket.once('error', onError);
      this.socket.once('connect', onConnect);
    });

    this.socket.setNoDelay(true);
    this.socket.on('data', (chunk) => this._onData(chunk));
    this.socket.on('error', (err) => this.emit('error', err));
    this.socket.on('close', () => this.emit('close'));

    this.parser.reset();
    this.closing = false;
    this.opened = true;
    return this;
  }

  _write(frame, callback) {
    this.socket.write(frame, callback);
  }

  async _closeHandle() {
    if (this.socket && !this.socket.destroyed) {
      await new Promise((resolve) => {
        this.socket.end(() => {
          this.socket.destroy();
          resolve();
        });
        setTimeout(resolve, 200);
      });
    }
    this.socket = null;
  }
}

module.exports = { TcpTransport, DEFAULT_PORT };
