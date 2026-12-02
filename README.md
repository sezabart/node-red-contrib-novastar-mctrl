# @novastar/novastar

Control NovaStar LED sending cards (**MCTRL300 / MCTRL600** family) over USB
serial — a Node.js library, a CLI, and a set of Node-RED nodes.

Verified end-to-end on NovaStar MCTRL hardware. Verified end-to-end on a
real **MCTRL300** driving a 1000×500 mm cabinet from a Banana Pi M5.

```
Controller
  serial       00312b0500000067
  model id     1
  screen       72 x 144 px
  brightness   30.2% (raw 77)
Ports
  port 1: 72x144 px  28.0 C  5.13 V
  port 2: no receiving card (ack 1)
```

## What works today

| | |
|---|---|
| Read brightness | ✔ live, from the first answering receiving card |
| Set brightness | ✔ live, broadcast to all cards |
| Screen size | ✔ live (controller registers + card config block) |
| Port / card detection | ✔ live (handles empty ports correctly) |
| Test patterns | ✔ write verified, register reads back |
| Blackout / freeze | protocol implemented, per NovaStar docs |
| Temperature / voltage | ⚠ decoded from the 82-byte monitor block, offsets inferred |
| Frame-rate control | ✘ not supported by the MCTRL300 (registers return `0xffff`) |

## Install

```bash
npm install @novastar/novastar
# or, from this repo
npm install && node cli.js status
```

Requirements: Node 18+, the CP210x driver (`cp210x` is in mainline Linux), and
the user in the `dialout` group. Close NovaLCT — only one process can hold the
serial port.

## CLI

```bash
node cli.js status                 # everything below, one shot
node cli.js info                   # serial, model id, baud
node cli.js size                   # configured canvas, px
node cli.js brightness             # read  -> 30.2% (raw 77)
node cli.js brightness 75          # set 75 %
node cli.js brightness --raw 191   # set the hardware value
node cli.js pattern red            # normal|red|green|blue|white|horizontal|...
node cli.js blackout on            # off = normal display
node cli.js freeze on
node cli.js scan --ports 2

# common options
--port /dev/ttyUSB0   --baud 115200   --ports 2   --json   --timeout 800
```

The serial port is auto-detected by USB ID (`10c4:ea60`); baud is probed
(115200 → 1048576 → 1000000 → 921600).

## Library

```js
const { NovastarDevice } = require('@novastar/novastar');

const device = await NovastarDevice.open();        // auto-detect port + baud

console.log(await device.getStatus());
// {
//   ok: true,
//   controller: { modelId: 1, serial: '00312b0500000067' },
//   screen: { width: 72, height: 144 },
//   brightness: { raw: 77, percent: 30.2, port: 1 },
//   ports: [
//     { port: 1, present: true, width: 72, height: 144,
//       temperatureC: 28, voltageV: 5.13, powerOk: true },
//     { port: 2, present: false, ack: 1 }
//   ],
//   errors: []
// }

await device.setBrightness(75);        // percent
await device.setBrightness({ raw: 191 });
await device.setTestPattern('red');    // or { allPorts: true }
await device.blackout(true);
await device.freeze(false);

await device.getBrightness();          // { raw, percent, port, index }
await device.getScreenSize();          // { width, height }
await device.probePort(0);             // { present, width, height, ack }
await device.getCardTelemetry(0);      // { temperatureC, voltageV, powerOk }

await device.close();
```

Everything is promise-based and serialised: one request on the wire at a time,
with per-request timeouts and retries. Failures inside `getStatus()` are
collected in `errors[]` instead of rejecting.

## Node-RED

The package registers four nodes:

| node | purpose |
|---|---|
| `novastar-config` | shared serial connection (one per controller) |
| `novastar-status` | emits the status object; optional poll interval |
| `novastar-brightness` | set (`0-100`, `{raw}`) or read (`msg.topic = "get"`) |
| `novastar-display` | test patterns, blackout, freeze |

They appear under the **novastar** category. Install into Node-RED with:

```bash
cd ~/.node-red
npm install /path/to/this/repo        # local checkout during development
```

or publish as `node-red-contrib-novastar-mctrl` for the flow library.

Example flow: `inject (10s) → novastar-status → debug`, and
`inject (75) → novastar-brightness`.

## Protocol notes

The full frame format, addressing rules, register map and the "what the
MCTRL300 does *not* support" list are in [docs/PROTOCOL.md](docs/PROTOCOL.md).

Two things worth knowing up front:

- **Reads cannot be broadcast.** Broadcast addressing (`port 0xFF`,
  index `0xFFFF`) works for writes only; a broadcast read returns `ack=5`.
- **Test patterns are per output port**, with a broadcast card index. Sending
  them to `port 0xFF` is acked but does nothing on an MCTRL300.

## Limitations / roadmap

- Temperature and voltage come from the 82-byte monitor block. The values look
  right (25 → 28 °C as the cabinet warmed; 5.13 V) but the field offsets should
  be cross-checked against NovaLCT before anyone alarms on them.
- One controller per process; no multi-card bus support yet.
- No Ethernet transport yet (TCP 5200) — the register layer is transport
  agnostic, so this is a small addition for VX/MCTRL660-class controllers.
- Model name is not reported by the MCTRL300 (`model id = 1`), so `model` is a
  configuration hint rather than something we detect.

## License

MIT. Protocol facts were derived from the projects listed in
[docs/PROTOCOL.md](docs/PROTOCOL.md); no GPL code was copied.
