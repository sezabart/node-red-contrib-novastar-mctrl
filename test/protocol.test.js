'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  encodeRequest,
  decodeFrame,
  FrameParser,
  checksum,
  DeviceType,
  Registers,
  percentToRaw,
  rawToPercent,
} = require('../src/protocol');

const strip = (f) => decodeFrame(f).frame;

test('checksum matches Novastar doc example (brightness = 0, broadcast)', () => {
  // 55 aa 00 00 fe ff 01 ff ff ff 01 00 01 00 00 02 01 00 00 55 5a
  const frame = encodeRequest({
    deviceType: DeviceType.ReceivingCard,
    port: 0xff,
    rcvIndex: 0xffff,
    destination: 0xff,
    address: Registers.BRIGHTNESS,
    data: [0x00],
    serial: 0,
  });
  assert.equal(frame.toString('hex'), '55aa0000feff01ffffff010001000002010000555a');
});

test('encodes the read request captured on hardware', () => {
  // TX 55 aa 00 01 fe 00 01 00 00 00 00 00 01 00 00 02 01 00 59 56
  const frame = encodeRequest({
    deviceType: DeviceType.ReceivingCard,
    port: 0,
    rcvIndex: 0,
    address: Registers.BRIGHTNESS,
    readLength: 1,
    serial: 1,
  });
  assert.equal(frame.toString('hex'), '55aa0001fe000100000000000100000201005956');
});

test('decodes the brightness reply captured on hardware', () => {
  // RX aa 55 00 01 00 fe 01 00 00 00 00 00 01 00 00 02 01 00 4d a6 56
  const raw = Buffer.from('aa55000100fe0100000000000100000201004da656', 'hex');
  const frame = strip(raw);
  assert.equal(frame.ack, 0);
  assert.equal(frame.serial, 1);
  assert.equal(frame.deviceType, DeviceType.ReceivingCard);
  assert.equal(frame.port, 0);
  assert.equal(frame.index, 0);
  assert.equal(frame.address, Registers.BRIGHTNESS);
  assert.equal(frame.length, 1);
  assert.equal(frame.data[0], 0x4d);
  assert.equal(frame.crcOk, true);
});

test('rejects a corrupted frame', () => {
  const raw = Buffer.from('aa55000100fe0100000000000100000201004da656', 'hex');
  raw[19] ^= 0xff; // break the checksum
  const frame = strip(raw);
  assert.equal(frame.crcOk, false);
});

test('parser handles split frames and noise', () => {
  const a = Buffer.from('aa55000100fe0100000000000100000201004da656', 'hex');
  const b = Buffer.from('aa55000200fe0100000000000100000201004da657', 'hex');

  const parser = new FrameParser();
  assert.deepEqual(parser.push(Buffer.from([0x00, 0x11])), []); // noise
  assert.deepEqual(parser.push(a.subarray(0, 7)), []); // partial
  const frames = parser.push(Buffer.concat([a.subarray(7), b]));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].serial, 1);
  assert.equal(frames[1].serial, 2);
});

test('percent/raw conversion', () => {
  assert.equal(percentToRaw(100), 255);
  assert.equal(percentToRaw(50), 128);
  assert.equal(percentToRaw(0), 0);
  assert.equal(rawToPercent(255), 100);
  assert.equal(rawToPercent(77), 30.2);
});

test('checksum is 0x5555 + sum of protocol bytes', () => {
  const buf = Buffer.from([0x00, 0xfe, 0x01, 0xff, 0xff, 0xff]);
  assert.equal(checksum(buf, 0, buf.length), (0x5555 + 0x00 + 0xfe + 0x01 + 0xff + 0xff + 0xff) & 0xffff);
});
