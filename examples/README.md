# Example: LED wall dashboard (Dashboard 2.0)

`flow-led-wall.json` is a **FlowFuse Dashboard 2.0** flow with:

- a status panel (serial, screen region, brightness, card temp/voltage, lux)
- a live line chart of **brightness %, temperature °C and light lx**
- a brightness slider (0–100 %)
- a "read brightness" button + gauge
- "test red" / "normal" buttons

> The earlier version of this flow used the deprecated `node-red-dashboard`
> (classic) nodes. This one requires Dashboard 2.0
> (`@flowfuse/node-red-dashboard`), node types `ui-base` / `ui-page` /
> `ui-group` / `ui-gauge` / `ui-chart` / etc.

## Install

```bash
cd ~/.node-red
npm install @flowfuse/node-red-dashboard
npm install /path/to/node-red-contrib-novastar-mctrl
```

Node-RED 5 requires Node.js ≥ 22.9. On the test device that is provided by nvm
(Node 23) for the `bart` user; the system Node 20 is left alone for
the display service.

Then **Import → Clipboard** the JSON, or drop it in as `flows.json`, and set in
the `MCTRL300` config node:

| field | value |
|---|---|
| Serial port | `auto` (or `/dev/ttyUSB0`) |
| Host | empty for USB, or the controller IP for TCP 5200 |
| Ports | `2` (MCTRL300), `6` (MCTRL600) |
| Pixel pitch | `6.94` (config only — never in status) |
| Orientation | `portrait` |

Open:

```
http://<node-red>:1880/dashboard/led-wall
```

(`/dashboard` redirects to the dashboard root.)

## Notes

- The chart is fed from `msg.metrics` emitted by the status node — one message
  per series, keyed by `msg.topic`. Add a series by adding a topic.
- The status node emits the full object on `msg.payload`; the DB/log side can
  forward that straight to the supervisor over MQTT or TCP.
- Brightness and test patterns are broadcast-ish: the slider affects the whole
  wall, patterns go to every configured port.
