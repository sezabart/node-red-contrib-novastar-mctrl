# Example: LED wall dashboard

`flow-led-wall.json` is a Node-RED Dashboard flow with:

- a status panel (serial, screen region, brightness, card temp/voltage, lux)
- a live line chart of **brightness %, temperature °C and light lx**
- a brightness slider (0–100 %)
- a "read brightness" button + gauge
- "test red" / "normal" buttons

## Install

```bash
cd ~/.node-red
npm install node-red-dashboard
npm install /path/to/node-red-contrib-novastar-mctrl
```

Then **Import → Clipboard** the JSON, open the `MCTRL300` config node and set:

| field | value |
|---|---|
| Serial port | `auto` (or `/dev/ttyUSB0`) |
| Host | empty for USB, or the controller IP for TCP 5200 |
| Ports | `2` (MCTRL300), `6` (MCTRL600) |
| Pixel pitch | `6.94` |
| Orientation | `portrait` |

Open `http://<node-red>:1880/ui`.

## Notes

- The chart is fed from `msg.metrics` emitted by the status node — one message
  per series, keyed by `msg.topic`. Add a series by adding a topic.
- The status node emits the full object on `msg.payload`; the DB/log side can
  forward that straight to the supervisor over MQTT or TCP.
- Brightness and test patterns are broadcast-ish: the slider affects the whole
  wall, patterns go to every configured port.
