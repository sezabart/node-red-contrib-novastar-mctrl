'use strict';

/**
 * In-memory transport for tests and replay.
 *
 * The handler receives the decoded request and the raw frame, and returns a
 * frame object ({ ack, serial, data }) or null for "no reply".
 */
class MemoryTransport {
  constructor(handler, { logger = null } = {}) {
    this.handler = handler;
    this.logger = logger;
    this.sent = [];
    this.closed = false;
  }

  async open() {
    this.closed = false;
  }

  async close() {
    this.closed = true;
  }

  async transact(request, { timeout } = {}) {
    const protocol = require('../protocol');
    const serial = (this.serial = ((this.serial || 0) + 1) & 0xff);
    const frame = protocol.encodeRequest({ ...request, serial });
    this.sent.push(frame);

    const reply = await this.handler({ ...request, serial, frame });
    if (reply === null || reply === undefined) {
      const err = new Error(`timeout after ${timeout || 800}ms`);
      err.code = 'NOVASTAR_TIMEOUT';
      throw err;
    }
    return {
      ack: reply.ack ?? 0,
      ackName: 'ok',
      serial: reply.serial ?? serial,
      deviceType: request.deviceType ?? 1,
      port: request.port ?? 0,
      index: request.rcvIndex ?? 0,
      io: request.data != null ? 1 : 0,
      address: request.address,
      length: (reply.data || Buffer.alloc(0)).length,
      data: Buffer.from(reply.data || []),
      crcOk: true,
      consumed: 0,
    };
  }
}

module.exports = { MemoryTransport };
