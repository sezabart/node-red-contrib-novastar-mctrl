# node-red-contrib-novastar-mctrl

Control NovaStar LED sending cards (**MCTRL300 / MCTRL600** family) over USB
serial or Ethernet — a Node.js library, a CLI, and Node-RED nodes.

Verified end-to-end on NovaStar MCTRL hardware. Verified end-to-end on a
real **MCTRL300** driving a 500×1000 mm portrait cabinet from a Banana Pi M5.

```
Controller
  serial       00312b0500000067
  model id     1
  link         serial:///dev/ttyUSB0
  screen       72 x 144 px at +0+0
  brightness   30.2% (raw 77)
  light        5 lx
Ports
  port 1: 72x144 px  28.0 C  5.13 V
  port 2: no receiving card (ack 1)
```

## What works today

| | |
|---|---|
| Read / set brightness | ✔ live, broadcast write, per-card read |
| Screen region | ✔ live: `x`, `y`, `width`, `height` in px (0,0 / 72×144) |
| Physical size | ✔ derived from configured pixel pitch (pitch itself is **not** on the card) |
| Port / card detection | ✔ live, handles empty ports correctly |
| Ambient light sensor | ✔ live (`lux`), sensor in the bottom-right corner |
| Temperature / voltage | ⚠ from the 82-byte monitor block, offsets inferred |
| Test patterns | ✔ per port; register reads back |
| Blackout / freeze | protocol implemented per NovaStar docs |
| Ethernet (TCP 5200) | ✔ same framing, `--host <ip>` |
| Frame-rate control | ✘ not supported by the MCTRL300 (`0xffff`) |

## Install

```bash
npm install node-red-contrib-novastar-mctrl
# or from a checkout
npm install && node cli.js status
```

Node 18+, CP210x driver (in mainline Linux), user in `dialout`. Close NovaLCT —
only one process can hold the serial port.

## CLI

```bash
node cli.js status                       # everything, one shot
node cli.js screen --pitch 6.94          # size, offset, physical size
node cli.js region 0                     # pixel region of port 1
node cli.js light                        # ambient light sensor (lux)
node cli.js brightness                   # read  -> 30.2% (raw 77)
node cli.js brightness 75                # set 75 %
node cli.js brightness --raw 191
node cli.js pattern red                  # normal|red|green|blue|white|horizontal|...
node cli.js blackout on
node cli.js freeze on
node cli.js scan --ports 2

# connection / metadata
--port /dev/ttyUSB0   --baud 115200   --host 192.168.2.50   --ports 2
--pitch 6.94          --orientation portrait
--json                --timeout 800
```

Serial port auto-detected by USB ID (`10c4:ea60`); baud probed
(115200 → 1048576 → 1000000 → 921600).

## Library

```js
const { NovastarDevice } = require('node-red-contrib-novastar-mctrl');

const device = await NovastarDevice.open({
  pitchMm: 6.94,          // from the NovaLCT project — not readable from the card
  orientation: 'portrait',
  // host: '192.168.2.50', // Ethernet instead of USB
});

const status = await device.getStatus();
// {
//   ok: true,
//   controller: { modelId: 1, serial: '00312b0500000067', transport: 'serial:///dev/ttyUSB0' },
//   screen: { x: 0, y: 0, width: 72, height: 144 },   // measured, pixels only
//   brightness: { raw: 77, percent: 30.2, port: 1, index: 0 },
//   light: { valid: true, lux: 5, raw: 0x8005 },
//   ports: [
//     { port: 1, present: true, width: 72, height: 144,
//       temperatureC: 28, voltageV: 5.13, powerOk: true },
//     { port: 2, present: false, ack: 1 }
//   ],
//   errors: []
// }

await device.getScreenRegion(0);   // { x: 0, y: 0, width: 72, height: 144, port: 1, area: 'legacy' }
await device.getLightSensor();     // { valid: true, lux: 5, raw: 0x8005 }

await device.setBrightness(75);
await device.setTestPattern('red', { allPorts: true });
await device.blackout(true);
await device.freeze(false);
```

Everything is promise-based and serialised (one request on the wire at a time,
with timeouts and retries). Failures inside `getStatus()` land in `errors[]`
instead of rejecting the call — that is the object to forward to the supervisor.

### Configuration vs. status

`getStatus()` contains only what the card actually reports. Pixel pitch, panel
orientation and anything in millimetres are **settings**, not measurements —
the card has no concept of them — so they never appear in the status object:

```js
const device = await NovastarDevice.open({ pitchMm: 6.94, orientation: 'portrait' });

device.config;                     // { model, ports, pitchMm: 6.94, orientation: 'portrait' }
await device.getPhysicalSize();    // { widthMm: 499.7, heightMm: 999.4, pitchMm: 6.94, source: 'derived' }
```

`getPhysicalSize()` is explicit about being derived, and it throws rather than
pretending when no pitch is configured.

### Where the pixels are

`getScreenRegion(port)` is the important one for content placement: it returns
the offset of the real LEDs inside the video frame plus their size. For this
cabinet that is `+0+0`, `72×144 px`. Draw there, not at 0,0 of a 1080p frame
unless they happen to match.

Pixel pitch is **not** in any readable register; the card only knows pixels.
Pitch, orientation and the mm dimensions therefore come from configuration
(`pitchMm`, `orientation`) and are echoed in `status.screen`.

## Node-RED

| node | purpose |
|---|---|
| `novastar-config` | shared connection (serial **or** TCP), pitch/orientation |
| `novastar-status` | emits `msg.payload` (full status) and `msg.metrics` (flat) |
| `novastar-brightness` | set (`0-100`, `{raw}`) or read (`msg.topic = "get"`) |
| `novastar-display` | test patterns, blackout, freeze |

`msg.metrics` is designed for charts/gauges:

```js
{ brightness: 30.2, temperature: 28, voltage: 5.13, lux: 5 }
```

A dashboard example with a live chart, slider and gauge is in
[examples/flow-led-wall.json](examples/flow-led-wall.json) (see
[examples/README.md](examples/README.md)).

## the supervisor integration

The library deliberately does not talk to the supervisor. The intended contract is:

1. NovaLCT configures the wall (size, position, brightness, pitch).
2. The BPi comes online, calls `getStatus()` once.
3. It publishes that object as-is over MQTT or TCP.
4. It keeps polling (5–30 s) and republishes; `msg.metrics` is there for the
   dashboard graphs.

The status object is stable and self-describing; see the field list above.

## Developing the light feedback loop

The ambient sensor sits in front of the panel, so whatever is on the wall is
the input to the loop. To put a known brightness up without going through
the supervisor:

```bash
node cli.js brightness 100      # panel at full output
node tools/fbfill.js white      # solid white frame straight to /dev/fb0
node cli.js light               # -> 944 lx
```

Measured on the test cabinet (72×144 px, 6.94 mm) at 100 % brightness:

| frame | lux |
|---|---|
| black | 6 |
| grey (#808080) | 161 |
| white | 944 |
| white @ 30 % brightness | 284 |
| white @ 5 % brightness | 49 |

`tools/fbfill.js` takes `white`, `black`, `grey`, `red`, `green`, `blue` or
`#rrggbb`, and `--loop <ms>` to keep repainting. It needs write access to
`/dev/fb0` (group `video`) and only works while nothing else owns the
framebuffer — stop the video service first.

## Protocol notes

Frame format, addressing rules, register map and the "what the MCTRL300 does
*not* support" list: [docs/PROTOCOL.md](docs/PROTOCOL.md).

Two sharp edges:

- **Reads cannot be broadcast.** Broadcast (`port 0xFF`, index `0xFFFF`) works
  for writes only; a broadcast read returns `ack=5`.
- **Test patterns are per output port**, with a broadcast card index. Sending
  them to `port 0xFF` is acked but does nothing on a 300.

## Limitations / roadmap

- Temperature/voltage offsets are inferred (values look right; not cross-checked
  against NovaLCT).
- One controller per instance; MCTRL600 (1 Mbaud, 6 ports) not tested yet.
- Ethernet transport is implemented but not yet exercised on hardware.
- Model name is not reported by the MCTRL300 (`model id = 1`); `model` is a hint.

## License

MIT. Protocol facts were derived from the projects listed in
[docs/PROTOCOL.md](docs/PROTOCOL.md); no GPL code was copied.
