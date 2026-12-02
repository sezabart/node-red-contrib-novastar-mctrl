'use strict';

const { EventEmitter } = require('node:events');
const { encodeRequest, FrameParser } = require('../protocol');

class TimeoutError extends Error {
  constructor(message, request) {
    super(message);
    this.name = 'NovastarTimeoutError';
    this.code = 'NOVASTAR_TIMEOUT';
    this.request = request;
  }
}

/**
 * Shared request/reply machinery for every transport (serial, TCP, ...).
 *
 * A sending card expects strict request -> reply pacing, so transactions are
 * serialised through a promise queue and matched to replies by the 1-byte
 * sequence number.
 */
class FrameTransport extends EventEmitter {
  constructor({ timeout = 800, retries = 1, logger = null } = {}) {
    super();
    this.timeout = timeout;
    this.retries = retries;
    this.logger = logger;
    this.parser = new FrameParser();
    this.pending = new Map();
    this.serial = 0;
    this.queue = Promise.resolve();
    this.closing = false;
    this.opened = false;
  }

  // eslint-disable-next-line no-unused-vars
  async open() {
    throw new Error('open() not implemented');
  }

  async close() {
    this.closing = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('transport closed'));
    }
    this.pending.clear();
    this.opened = false;
    await this._closeHandle();
  }

  async _closeHandle() {}

  /**
   * Send one request and wait for its reply.
   * @param {object} request see protocol.encodeRequest
   * @returns {Promise<object>} decoded reply frame
   */
  transact(request, { timeout, retries } = {}) {
    const run = () => this._run(request, timeout, retries);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async _run(request, timeout, retries) {
    const attempts = 1 + (retries ?? this.retries);
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await this._once(request, timeout ?? this.timeout);
      } catch (err) {
        lastError = err;
        if (this.closing) break;
      }
    }
    throw lastError;
  }

  _once(request, timeout) {
    return new Promise((resolve, reject) => {
      if (!this.opened) {
        reject(new Error('transport is not open'));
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

      this._write(frame, (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(serial);
        reject(err);
      });
    });
  }

  /** Write raw bytes; subclasses implement this. */
  // eslint-disable-next-line no-unused-vars
  _write(frame, callback) {
    throw new Error('_write() not implemented');
  }

  /** Feed a chunk of received bytes through the frame parser. */
  _onData(chunk) {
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
}

module.exports = { FrameTransport, TimeoutError };
