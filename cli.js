#!/usr/bin/env node
'use strict';

const { NovastarDevice } = require('./src');

const USAGE = `
nova — control a NovaStar MCTRL sending card over USB

Usage:
  nova status   [--json] [--port /dev/ttyUSB0] [--baud 115200] [--ports 2]
  nova info     [--json] ...
  nova size     [--json] ...
  nova brightness [0-100]        get, or set percent
  nova brightness --raw 0-255    get, or set raw value
  nova pattern <name>            normal|red|green|blue|white|horizontal|vertical|slash|grayscale
  nova blackout <on|off>
  nova freeze   <on|off>
  nova scan     [--ports N]

Options:
  --port <path>   serial device (default: auto-detect CP210x 10c4:ea60)
  --baud <n>      force baud rate
  --ports <n>     number of output ports (default 2)
  --json          machine-readable output
  --timeout <ms>  request timeout (default 800)
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') args.json = true;
    else if (arg === '--raw') args.raw = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg.startsWith('--')) {
      const key = arg.slice(2);
      args[key] = argv[++i];
    } else {
      args._.push(arg);
    }
  }
  return args;
}

const pct = (n) => `${n}%`;

async function openDevice(args) {
  return NovastarDevice.open({
    path: args.port,
    baudRate: args.baud ? Number(args.baud) : undefined,
    ports: args.ports ? Number(args.ports) : 2,
    timeout: args.timeout ? Number(args.timeout) : undefined,
  });
}

function printStatus(status) {
  const { controller, screen, brightness, ports } = status;
  console.log('Controller');
  console.log(`  serial       ${controller.serial || '-'}`);
  console.log(`  model id     ${controller.modelId ?? '-'}`);
  console.log(`  screen       ${screen.width ?? '?'} x ${screen.height ?? '?'} px`);
  console.log(`  brightness   ${brightness ? `${pct(brightness.percent)} (raw ${brightness.raw})` : '-'}`);
  console.log('Ports');
  if (!ports.length) console.log('  (none)');
  for (const p of ports) {
    if (!p.present) {
      console.log(`  port ${p.port}: no receiving card (ack ${p.ack ?? '-'})`);
      continue;
    }
    const t = p.temperatureC == null ? '' : `  ${p.temperatureC.toFixed(1)} C`;
    const v = p.voltageV == null ? '' : `  ${p.voltageV.toFixed(2)} V`;
    console.log(`  port ${p.port}: ${p.width}x${p.height} px${t}${v}`);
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
      case 'status': {
        const status = await device.getStatus({ ports: args.ports ? Number(args.ports) : device.ports });
        if (args.json) console.log(JSON.stringify(status, null, 2));
        else printStatus(status);
        break;
      }

      case 'info': {
        const info = await device.getControllerInfo();
        const out = { ...info, baudRate: device.info.baudRate };
        if (args.json) console.log(JSON.stringify(out, null, 2));
        else {
          console.log(`serial    ${out.serial || '-'}`);
          console.log(`model id  ${out.modelId ?? '-'}`);
          console.log(`baud      ${out.baudRate}`);
        }
        break;
      }

      case 'size': {
        const size = await device.getScreenSize();
        if (args.json) console.log(JSON.stringify(size, null, 2));
        else console.log(`${size.width} x ${size.height} px`);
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
        const result = await device.setTestPattern(name);
        console.log(`pattern ${result.pattern} (${result.code})`);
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
        const ports = args.ports ? Number(args.ports) : device.ports;
        const list = [];
        for (let p = 0; p < ports; p++) list.push(await device.probePort(p));
        if (args.json) console.log(JSON.stringify(list, null, 2));
        else
          for (const p of list)
            console.log(
              `port ${p.port}: ${p.present ? `${p.width}x${p.height} px` : 'empty'}`,
            );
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
