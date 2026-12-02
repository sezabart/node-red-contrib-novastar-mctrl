#!/usr/bin/env node
'use strict';

/**
 * Fill the local framebuffer with a solid colour.
 *
 * Handy when developing the ambient-light feedback loop: the sensor sits in
 * front of the panel, so putting a known colour on the wall gives a known lux
 * reading to calibrate against.
 *
 *   node tools/fbfill.js white
 *   node tools/fbfill.js black
 *   node tools/fbfill.js grey  # 50 %
 *   node tools/fbfill.js '#808080'
 *   node tools/fbfill.js white --loop 500   # re-fill every 500 ms
 *
 * Requires write access to /dev/fb0 (group `video` on Armbian).
 */

const fs = require('node:fs');

const FB = process.env.FBDEV || '/dev/fb0';
const SYS = '/sys/class/graphics/fb0';

const NAMED = {
  black: 0x000000,
  white: 0xffffff,
  red: 0xff0000,
  green: 0x00ff00,
  blue: 0x0000ff,
  grey: 0x808080,
  gray: 0x808080,
};

function sys(name) {
  return fs.readFileSync(`${SYS}/${name}`, 'utf8').trim();
}

function readGeometry() {
  const bpp = Number(sys('bits_per_pixel'));
  const stride = Number(sys('stride'));
  const [width, height] = sys('virtual_size').split(',').map(Number);
  if (bpp !== 32) throw new Error(`unsupported framebuffer depth: ${bpp} bpp`);
  return { width, height, stride, bytesPerPixel: bpp / 8 };
}

function parseColour(value) {
  const key = String(value || 'white').toLowerCase();
  if (key in NAMED) return NAMED[key];

  const m = /^#?([0-9a-f]{6})$/i.exec(key);
  if (m) return parseInt(m[1], 16);

  throw new Error(`unknown colour "${value}" (use white/black/grey/red/green/blue or #rrggbb)`);
}

function buildRow(colour, stride) {
  const pixel = Buffer.alloc(4);
  // fbdev on this platform is 32 bpp little-endian: memory order B,G,R,A
  pixel.writeUInt32LE((0xff000000 | colour) >>> 0, 0);

  const row = Buffer.alloc(stride);
  for (let i = 0; i < stride; i += 4) pixel.copy(row, i);
  return row;
}

function fill(fd, geometry, row) {
  let offset = 0;
  for (let y = 0; y < geometry.height; y++) {
    offset += fs.writeSync(fd, row, 0, row.length, offset);
  }
}

function main() {
  const args = process.argv.slice(2);
  const colourArg = args.find((a) => !a.startsWith('--')) || 'white';
  const loopAt = args.indexOf('--loop');
  const loopMs = loopAt >= 0 ? Number(args[loopAt + 1] || 500) : 0;

  const geometry = readGeometry();
  const colour = parseColour(colourArg);
  const row = buildRow(colour, geometry.stride);

  const fd = fs.openSync(FB, 'r+');
  const paint = () => {
    fill(fd, geometry, row);
    process.stdout.write(
      `filled ${FB} (${geometry.width}x${geometry.height}) with #${colour
        .toString(16)
        .padStart(6, '0')}\n`,
    );
  };

  paint();
  if (loopMs > 0) {
    setInterval(paint, loopMs);
    // keep the process alive until killed
  } else {
    fs.closeSync(fd);
  }
}

main();
