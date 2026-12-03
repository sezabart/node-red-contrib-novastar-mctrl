'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { NovastarDevice } = require('../src/device');
const { MemoryTransport } = require('../src/transport/memory');
const { decodeFrame, Registers, DeviceType } = require('../src/protocol');

// 256-byte receiving-card config block captured from the real cabinet.
const CONFIG_BLOCK = Buffer.from(
  '1c4dffffffff3f0032002448a306010b0610325400020248009000180060006000002003010f11800000140003000081006460000e03a86119050c1205040810000000000000000c0c0c0c0c0c0000800003000010325400000000e4ffffff05ff010000000000ffff20e520e50060e5ffffffffffffffff00000000000000000002000c1824303c0000ffff7ae52de52de539ef0001ff05ff0000ff00000000000000005b075b075b075b070e00ffffffff0200050005060708090a0b000102030405161718191a1b1011121314150c0d0e0f1c1d1e1f0001ff0003000006ffffffffffffffff60000770018001800400aaffffffffffffff020000ff00',
  'hex',
);

const progInfo = (text) => {
  const buf = Buffer.alloc(64);
  Buffer.from(text, 'latin1').copy(buf, 8);
  return buf;
};

function fakeMctrl300() {
  return new MemoryTransport((req) => {
    const sender = req.deviceType === DeviceType.SenderCard;
    const isWrite = req.data !== null && req.data !== undefined;

    // broadcasts are writes only: ack them immediately
    if (isWrite) return { ack: 0, data: Buffer.alloc(0) };

    if (sender && req.address === Registers.CONTROLLER_MODEL_ID) return { data: Buffer.from([0x01, 0x00]) };
    if (sender && req.address === Registers.CONTROLLER_SERIAL)
      return { data: Buffer.from('00312b0500000067', 'hex') };
    if (sender && req.address === Registers.SCREEN_WIDTH) return { data: Buffer.from([0x48, 0x00]) };
    if (sender && req.address === Registers.SCREEN_HEIGHT) return { data: Buffer.from([0x90, 0x00]) };
    if (sender && req.address === Registers.PORT_WIDTH) return { data: Buffer.from([0x48, 0x00]) };
    if (sender && req.address === Registers.PORT_HEIGHT) return { data: Buffer.from([0x90, 0x00]) };
    if (sender && req.address === Registers.PORT_OFFSET_X) return { data: Buffer.from([0x00, 0x00]) };
    if (sender && req.address === Registers.PORT_OFFSET_Y) return { data: Buffer.from([0x00, 0x00]) };
    if (sender && req.address === Registers.LIGHT_SENSOR) return { data: Buffer.from([0x23, 0x80]) };
    if (sender && req.address === Registers.MCU_PROGRAM_INFO) {
      return { data: progInfo('2022.12.12 MCTRL300 V4.7.10.0.ST') };
    }
    if (sender && req.address === Registers.FPGA_PROGRAM_INFO) {
      return { data: progInfo('2020.09.07 MCTRL300 V4.7.8.0') };
    }
    if (sender && req.address === Registers.AUTO_BRIGHTNESS) return { data: Buffer.from([0x00]) };
    if (sender && req.address === Registers.PRESET) return { data: Buffer.from([0x01]) };
    if (sender && req.address === Registers.INPUT_STATUS) return { data: Buffer.from([0x01]) };
    if (
      sender &&
      req.address >= Registers.CARD_COUNT_BASE &&
      req.address < Registers.CARD_COUNT_BASE + 64
    ) {
      return { data: Buffer.from([0x01, 0x00]) };
    }
    if (!sender && req.address === Registers.COLOR_GAINS) {
      return { data: Buffer.from([0xf0, 0xf0, 0xf0, 0x00]) };
    }
    if (!sender && req.address === Registers.POINT_TABLE_SIZE) return { data: Buffer.from([0x60, 0x00]) };
    if (!sender && req.address === Registers.SCAN_MODE) return { data: Buffer.from([0x06]) };
    if (!sender && req.address === Registers.COLOR_INFO) return { data: Buffer.from([0xff]) };
    if (!sender && req.address === Registers.COLOR_SUPPORT_INFO) return { data: Buffer.from([0x33]) };

    if (!sender && req.address === Registers.BRIGHTNESS) {
      if (req.port !== 0) return { ack: 1, data: Buffer.alloc(0) };
      return { data: Buffer.from([0x4d]) };
    }

    if (!sender && req.address === Registers.CONFIG_BLOCK) {
      // port 1 has no chain on this card: ack 1
      if (req.port !== 0) return { ack: 1, data: Buffer.alloc(0) };
      return { data: CONFIG_BLOCK };
    }

    if (!sender && req.address === Registers.MONITOR_BLOCK) {
      const block = Buffer.alloc(82);
      block[0] = 0x80;
      block[1] = 0x32; // 50 -> 25.0 C
      block[2] = 0x00;
      block[3] = 0xab; // 171 -> 5.13 V
      return { data: block };
    }

    if (!sender && req.address === Registers.POWER_WORK_STATE) return { data: Buffer.from([0x01, 0x00]) };

    // writes (and anything else) ack with no payload
    return { ack: 0, data: Buffer.alloc(0) };
  });
}

function lastFrame(transport) {
  return decodeFrame(transport.sent[transport.sent.length - 1]).frame;
}

test('reads controller info', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  const info = await device.getControllerInfo();
  assert.equal(info.modelId, 1);
  assert.equal(info.serial, '00312b0500000067');
});

test('reads configured screen size', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  assert.deepEqual(await device.getScreenSize(), { width: 72, height: 144 });
});

test('detects a card on port 1 and an empty port 2', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const p0 = await device.probePort(0);
  assert.equal(p0.present, true);
  assert.equal(p0.width, 72);
  assert.equal(p0.height, 144);

  const p1 = await device.probePort(1);
  assert.equal(p1.present, false);
  assert.equal(p1.ack, 1);
});

test('reads brightness from the first answering card', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const b = await device.getBrightness();
  assert.equal(b.raw, 0x4d);
  assert.equal(b.percent, 30.2);
  assert.equal(b.port, 1);
});

test('setBrightness(50) broadcasts raw 128', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  const result = await device.setBrightness(50);
  assert.equal(result.raw, 128);

  const frame = lastFrame(transport);
  assert.equal(frame.address, Registers.BRIGHTNESS);
  assert.equal(frame.port, 0xff);
  assert.equal(frame.index, 0xffff);
  assert.equal(frame.io, 1);
  assert.deepEqual([...frame.data], [128]);
});

test('setBrightness({raw:200}) sends the raw value', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  const result = await device.setBrightness({ raw: 200 });
  assert.equal(result.raw, 200);
  assert.deepEqual([...lastFrame(transport).data], [200]);
});

test('test pattern writes the right code', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  const result = await device.setTestPattern('red');
  assert.equal(result.code, 2);
  assert.deepEqual(result.ports, [1]);
  const frame = lastFrame(transport);
  assert.equal(frame.address, Registers.TEST_PATTERN);
  assert.equal(frame.port, 0);
  assert.equal(frame.index, 0xffff);
  assert.deepEqual([...frame.data], [2]);
});

test('test pattern can target every port', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  const result = await device.setTestPattern('white', { allPorts: true });
  assert.deepEqual(result.ports, [1, 2]);
  const sent = transport.sent.slice(-2).map((f) => decodeFrame(f).frame);
  assert.deepEqual(sent.map((f) => f.port), [0, 1]);
  assert.deepEqual(sent.map((f) => [...f.data]), [[5], [5]]);
});

test('blackout / freeze write the documented registers', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  await device.blackout(true);
  assert.equal(lastFrame(transport).address, Registers.DISPLAY_MODE);
  assert.deepEqual([...lastFrame(transport).data], [0xff]);

  await device.freeze(false);
  assert.equal(lastFrame(transport).address, Registers.FREEZE);
  assert.deepEqual([...lastFrame(transport).data], [0x00]);
});

test('getStatus aggregates everything and decodes telemetry', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const status = await device.getStatus();
  assert.equal(status.ok, true);
  assert.deepEqual(status.screen, { x: 0, y: 0, width: 72, height: 144 });
  assert.equal(status.brightness.raw, 77);
  assert.equal(status.ports.length, 2);

  const card = status.ports[0];
  assert.equal(card.present, true);
  assert.equal(card.temperatureC, 25);
  assert.equal(card.voltageV, 5.13);
  assert.equal(card.powerOk, true);

  assert.equal(status.ports[1].present, false);
});

test('reads the pixel region of an output port', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const region = await device.getScreenRegion(0);
  assert.deepEqual(region, { x: 0, y: 0, width: 72, height: 144, port: 1, area: 'legacy' });
});

test('pitch is configuration, not status', async () => {
  const device = new NovastarDevice(fakeMctrl300(), {
    ports: 2,
    pitchMm: 6.94,
    orientation: 'portrait',
  });

  const screen = await device.getScreen();
  assert.deepEqual(screen, { x: 0, y: 0, width: 72, height: 144 });

  const status = await device.getStatus();
  assert.deepEqual(status.screen, { x: 0, y: 0, width: 72, height: 144 });
  for (const key of ['pitchMm', 'widthMm', 'heightMm', 'orientation']) {
    assert.equal(key in status.screen, false, `${key} must not leak into status`);
  }

  assert.deepEqual(device.config, {
    model: 'unknown',
    ports: 2,
    pitchMm: 6.94,
    orientation: 'portrait',
  });

  const physical = await device.getPhysicalSize();
  assert.deepEqual(physical, {
    widthMm: 499.7,
    heightMm: 999.4,
    pitchMm: 6.94,
    source: 'derived',
  });
});

test('getPhysicalSize refuses to invent a pitch', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  await assert.rejects(() => device.getPhysicalSize(), /pitch is not configured/);
});

test('reads model and firmware versions', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const v = await device.getVersionInfo();
  assert.equal(v.model, 'MCTRL300');
  assert.equal(v.mcu.date, '2022.12.12');
  assert.equal(v.mcu.version, '4.7.10.0.ST');
  assert.equal(v.fpga.date, '2020.09.07');
  assert.equal(v.fpga.version, '4.7.8.0');
});

test('status carries model and firmware', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const status = await device.getStatus();
  assert.equal(status.controller.model, 'MCTRL300');
  assert.equal(status.controller.mcu.version, '4.7.10.0.ST');
  assert.equal(status.controller.fpga.version, '4.7.8.0');
});

test('reads card count, gains, point table and auto-brightness', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  assert.equal(await device.getCardCount(0), 1);
  const gains = await device.getColorGains();
  assert.deepEqual([gains.red, gains.green, gains.blue], [0xf0, 0xf0, 0xf0]);
  const points = await device.getPointTable();
  assert.equal(points.size, 96);
  assert.equal(points.liveDetection, false);
  assert.equal((await device.getAutoBrightness()).enabled, false);
});

test('setAutoBrightness writes 125 / 255', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  await device.setAutoBrightness(true);
  assert.equal(lastFrame(transport).address, Registers.AUTO_BRIGHTNESS);
  assert.deepEqual([...lastFrame(transport).data], [125]);
  await device.setAutoBrightness(false);
  assert.deepEqual([...lastFrame(transport).data], [255]);
});

test('setColorGains writes rrggbb + pad', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  await device.setColorGains({ red: 200, green: 180, blue: 240 });
  assert.deepEqual([...lastFrame(transport).data], [200, 180, 240, 0]);
});

test('health includes auto-brightness and per-port scan/count', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const health = await device.getHealth();
  assert.equal(health.autoBrightness.enabled, false);
  assert.equal(health.ports[0].scanLabel, '1/6');
  assert.equal(health.ports[0].count, 1);
});

test('reads card scan mode and colour config', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const cfg = await device.getCardConfig(0);
  assert.equal(cfg.scanMode, 6);
  assert.equal(cfg.scanLabel, '1/6');
  assert.equal(cfg.colorInfo, 0xff);
  assert.equal(cfg.colorSupport, 0x33);
  assert.ok(cfg.configBlock.startsWith('1c4d'));
});

test('writes the scan mode', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  const result = await device.setScanMode(3);
  assert.deepEqual(result, { scanMode: 3, scanLabel: '1/3' });
  const frame = lastFrame(transport);
  assert.equal(frame.address, Registers.SCAN_MODE);
  assert.equal(frame.port, 0);
  assert.equal(frame.index, 0);
  assert.deepEqual([...frame.data], [3]);
});

test('rejects an invalid scan mode', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  await assert.rejects(() => device.setScanMode(0), /invalid scan mode/);
});

test('reads preset and input status', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  assert.deepEqual(await device.getPreset(), { preset: 1 });
  assert.deepEqual(await device.getInputStatus(), { raw: 1, signal: true });
});

test('setPreset writes the preset byte', async () => {
  const transport = fakeMctrl300();
  const device = new NovastarDevice(transport, { ports: 2 });
  await device.setPreset(3);
  assert.equal(lastFrame(transport).address, Registers.PRESET);
  assert.deepEqual([...lastFrame(transport).data], [3]);
});

test('rejects an invalid preset', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  await assert.rejects(() => device.setPreset(27), /invalid preset/);
});

test('chunks reads larger than 256 bytes', async () => {
  const calls = [];
  const transport = new MemoryTransport((req) => {
    calls.push({ address: req.address, length: req.readLength });
    return { data: Buffer.alloc(req.readLength, req.readLength & 0xff) };
  });
  const device = new NovastarDevice(transport, { ports: 2 });
  const data = await device.read(0x1000, 300, { port: 0, index: 0 });
  assert.equal(data.length, 300);
  assert.deepEqual(calls.map((c) => c.length), [256, 44]);
  assert.deepEqual(calls.map((c) => c.address), [0x1000, 0x1100]);
});

test('reads the ambient light sensor', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  const light = await device.getLightSensor();
  assert.equal(light.valid, true);
  assert.equal(light.lux, 35);
  assert.equal(light.raw, 0x8023);
});

test('unknown pattern is rejected', async () => {
  const device = new NovastarDevice(fakeMctrl300(), { ports: 2 });
  await assert.rejects(() => device.setTestPattern('disco'), /unknown pattern/);
});
