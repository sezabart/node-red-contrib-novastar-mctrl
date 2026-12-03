#!/usr/bin/env node
'use strict';

const { NovastarDevice } = require('./src');

const USAGE = `
nova — control a NovaStar MCTRL sending card over USB or Ethernet

Usage:
  nova status   [--json] [connection options]
  nova info     [--json]
  nova screen   [--json]          size, offset, physical size
  nova region   [portIndex]       pixel region of one output port
  nova card     [portIndex]       receiving-card scan mode / colour config
  nova scanmode [1-64]            get/set receiving-card scan mode
  nova versions                   model + MCU/FPGA firmware
  nova autobright [on|off]        hardware auto-brightness
  nova gains [r g b]              per-channel gain (default 240 240 240)
  nova preset [1-26]              get/recall a screen preset
  nova input                      input signal status
  nova light    [--no-trigger]    ambient light sensor (lux)
  nova brightness [0-100]         get, or set percent
  nova brightness --raw 0-255     get, or set raw value
  nova pattern <name>             normal|red|green|blue|white|horizontal|vertical|slash|grayscale
  nova blackout <on|off>
  nova freeze   <on|off>
  nova scan     [--ports N]

Connection:
  --port <path>        serial device (default: auto-detect CP210x 10c4:ea60)
  --baud <n>           force baud rate
  --host <ip>          use TCP instead of serial (port 5200 by default)
  --tcp-port <n>       TCP port (default 5200)
  --ports <n>          number of output ports (default 2)

Display metadata (not stored on the card):
  --pitch <mm>         pixel pitch, e.g. 6.94
  --orientation <o>    portrait | landscape

Other:
  --json               machine-readable output
  --timeout <ms>       request timeout (default 800)
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') args.json = true;
    else if (arg === '--raw') args.raw = true;
    else if (arg === '--no-trigger') args.trigger = false;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--')) {
      args[arg.slice(2)] = argv[++i];
    } else {
      args._.push(arg);
    }
  }
  return args;
}

const pct = (n) => `${n}%`;
const num = (v) => (v === undefined ? undefined : Number(v));

async function openDevice(args) {
  return NovastarDevice.open({
    path: args.port,
    host: args.host,
    tcpPort: num(args['tcp-port']),
    baudRate: num(args.baud),
    ports: num(args.ports) ?? 2,
    pitchMm: num(args.pitch) ?? null,
    orientation: args.orientation || null,
    timeout: num(args.timeout),
  });
}

function printStatus(status) {
  const { controller, screen, brightness, light, ports } = status;

  console.log('Controller');
  console.log(`  model        ${controller.model || '-'}`);
  console.log(`  serial       ${controller.serial || '-'}`);
  console.log(`  model id     ${controller.modelId ?? '-'}`);
  if (controller.mcu) console.log(`  mcu          ${controller.mcu.version} (${controller.mcu.date})`);
  if (controller.fpga) console.log(`  fpga         ${controller.fpga.version} (${controller.fpga.date})`);
  console.log(`  link         ${controller.transport || '-'}`);

  const offset = screen.x == null ? '' : ` at +${screen.x}+${screen.y}`;
  console.log(`  screen       ${screen.width ?? '?'} x ${screen.height ?? '?'} px${offset}`);

  console.log(`  brightness   ${brightness ? `${pct(brightness.percent)} (raw ${brightness.raw})` : '-'}`);
  console.log(`  light        ${light && light.valid ? `${light.lux} lx` : 'no sensor'}`);
  if (status.autoBrightness) {
    console.log(`  auto bright  ${status.autoBrightness.enabled ? 'on' : 'off'}`);
  }
  if (status.input) {
    console.log(`  input        ${status.input.signal ? 'signal' : 'no signal'}`);
  }
  if (status.preset) {
    console.log(`  preset       ${status.preset.preset}`);
  }

  console.log('Ports');
  if (!ports.length) console.log('  (none)');
  for (const p of ports) {
    if (!p.present) {
      console.log(`  port ${p.port}: no receiving card (ack ${p.ack ?? '-'})`);
      continue;
    }
    const t = p.temperatureC == null ? '' : `  ${p.temperatureC.toFixed(1)} C`;
    const v = p.voltageV == null ? '' : `  ${p.voltageV.toFixed(2)} V`;
    const scan = p.scanLabel ? `  scan ${p.scanLabel}` : '';
    const count = p.count != null ? `  cards ${p.count}` : '';
    console.log(`  port ${p.port}: ${p.width}x${p.height} px${t}${v}${scan}${count}`);
  }
  if (status.errors.length) {
    console.log('Warnings');
    for (const e of status.errors) console.log(`  ${e.section}: ${e.message}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || 'status';

  if (args.help) {
    console.log(USAGE);
    return;
  }

  const device = await openDevice(args);
  try {
    switch (cmd) {
      case 'status':
      case 'health': {
        const status = await device.getStatus({ ports: device.ports });
        if (args.json) console.log(JSON.stringify(status, null, 2));
        else printStatus(status);
        break;
      }

      case 'info': {
        const info = await device.getControllerInfo();
        const out = { ...info, baudRate: device.info.baudRate, transport: device.info.transport };
        if (args.json) console.log(JSON.stringify(out, null, 2));
        else {
          console.log(`serial    ${out.serial || '-'}`);
          console.log(`model id  ${out.modelId ?? '-'}`);
          console.log(`link      ${out.transport}`);
          if (out.baudRate) console.log(`baud      ${out.baudRate}`);
        }
        break;
      }

      case 'screen': {
        const screen = await device.getScreen();
        const out = { ...screen };
        // physical size exists only if a pitch was configured; it is derived
        if (args.pitch) out.physical = await device.getPhysicalSize();

        if (args.json) console.log(JSON.stringify(out, null, 2));
        else {
          let line = `${screen.width} x ${screen.height} px at +${screen.x ?? '?'}+${screen.y ?? '?'}`;
          if (out.physical) {
            line += `  [derived: ${out.physical.widthMm} x ${out.physical.heightMm} mm at ${out.physical.pitchMm} mm pitch]`;
          }
          console.log(line);
        }
        break;
      }

      case 'region': {
        const port = args._[1] !== undefined ? Number(args._[1]) : 0;
        const region = await device.getScreenRegion(port);
        if (args.json) console.log(JSON.stringify(region, null, 2));
        else console.log(`port ${region.port}: ${region.width}x${region.height} at +${region.x}+${region.y}`);
        break;
      }

      case 'card': {
        const port = args._[1] !== undefined ? Number(args._[1]) : 0;
        const card = await device.getCardConfig(port);
        if (args.json) console.log(JSON.stringify(card, null, 2));
        else {
          console.log(`card on port ${card.port}:`);
          console.log(`  scan mode    ${card.scanMode} (${card.scanLabel})`);
          console.log(`  colour info  0x${(card.colorInfo ?? 0).toString(16)}`);
          console.log(`  colour supp  0x${(card.colorSupport ?? 0).toString(16)}`);
          console.log(`  config       ${(card.configBlock || '').slice(0, 64)}...`);
        }
        break;
      }

      case 'preset': {
        const value = args._[1];
        const result =
          value === undefined ? await device.getPreset() : await device.setPreset(Number(value));
        console.log(JSON.stringify(result));
        break;
      }

      case 'input': {
        console.log(JSON.stringify(await device.getInputStatus()));
        break;
      }

      case 'versions': {
        const v = await device.getVersionInfo();
        if (args.json) console.log(JSON.stringify(v, null, 2));
        else {
          console.log(`model  ${v.model || '?'}`);
          if (v.mcu) console.log(`mcu    ${v.mcu.version} (${v.mcu.date})`);
          if (v.fpga) console.log(`fpga   ${v.fpga.version} (${v.fpga.date})`);
        }
        break;
      }

      case 'autobright': {
        const value = args._[1];
        const result =
          value === undefined
            ? await device.getAutoBrightness()
            : await device.setAutoBrightness(String(value).toLowerCase() !== 'off');
        console.log(JSON.stringify(result));
        break;
      }

      case 'gains': {
        const [r, g, b] = args._.slice(1);
        const result =
          r === undefined
            ? await device.getColorGains()
            : await device.setColorGains({ red: Number(r), green: Number(g), blue: Number(b) });
        console.log(JSON.stringify(result));
        break;
      }

      case 'scanmode': {
        const value = args._[1];
        if (value === undefined) {
          const card = await device.getCardConfig(0);
          console.log(`scan mode ${card.scanMode} (${card.scanLabel})`);
        } else {
          const result = await device.setScanMode(Number(value));
          console.log(`scan mode set to ${result.scanMode} (${result.scanLabel})`);
        }
        break;
      }

      case 'light': {
        const light = await device.getLightSensor({ trigger: args.trigger !== false });
        if (args.json) console.log(JSON.stringify(light, null, 2));
        else console.log(light.valid ? `${light.lux} lx` : 'sensor not present');
        break;
      }

      case 'brightness': {
        const value = args._[1];
        const result =
          value === undefined
            ? await device.getBrightness()
            : await device.setBrightness(args.raw ? { raw: Number(value) } : Number(value));
        if (args.json) console.log(JSON.stringify(result, null, 2));
        else console.log(`${pct(result.percent)} (raw ${result.raw})`);
        break;
      }

      case 'pattern': {
        const name = args._[1];
        if (!name) throw new Error(`missing pattern name\n${USAGE}`);
        const result = await device.setTestPattern(name, { allPorts: true });
        console.log(`pattern ${result.pattern} (${result.code}) on ports ${result.ports.join(',')}`);
        break;
      }

      case 'blackout':
      case 'freeze': {
        const on = String(args._[1] || 'on').toLowerCase() !== 'off';
        const result = cmd === 'blackout' ? await device.blackout(on) : await device.freeze(on);
        console.log(JSON.stringify(result));
        break;
      }

      case 'scan': {
        const list = [];
        for (let p = 0; p < device.ports; p++) list.push(await device.probePort(p));
        if (args.json) console.log(JSON.stringify(list, null, 2));
        else
          for (const p of list)
            console.log(`port ${p.port}: ${p.present ? `${p.width}x${p.height} px` : 'empty'}`);
        break;
      }

      default:
        console.error(`unknown command "${cmd}"\n${USAGE}`);
        process.exitCode = 1;
    }
  } finally {
    await device.close();
  }
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exitCode = 1;
});
