# Example: LED wall dashboard (Dashboard 2.0)

`flow-led-wall.json` is a **FlowFuse Dashboard 2.0** flow with:

- a status panel with a **freshness badge** — LIVE / STALE / OFFLINE / READ
  ERROR plus the reading's age — and the key numbers (brightness, ambient
  lux, card temp/voltage, screen region) as large glanceable tiles
- a live line chart of the **ambient light sensor (lux)**
- a **scatter of lux vs brightness** (x = brightness %, y = lux) — the sensor
  response curve, so a wall that stops tracking is visible at a glance
- a lux gauge
- a brightness slider (0–100 %)
- a **hardware auto-brightness toggle** (kept in sync from the card's state)
- "test red" / "normal" buttons

The sensor is mounted **above** the display, facing ambient light — so lux is
independent of what the wall is showing and the scatter is a genuine health
signal.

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

- The status panel is a `ui-template` (`ns_view`) fed by `ns_fmt`, which
  marshals each snapshot into a small view model. A 1 s `age tick` re-sends it
  so the age counts up without extra device I/O, and a `catch` node feeds read
  failures back in. The snapshot is cached in flow context, so a dead link
  keeps showing the last values — dimmed, with the state spelled out:

  | state | meaning |
  |---|---|
  | **LIVE** | read within the last 12 s (two missed polls) |
  | **STALE** | 12–60 s old; values held, dimmed |
  | **OFFLINE** | nothing for over 60 s; values held, dimmed |
  | **READ ERROR** | the last read threw (unplugged USB, port busy, no reply) |

  Thresholds are the `LIVE_MS` / `STALE_MS` constants at the top of `ns_fmt`.
- The line chart and gauge are fed from `msg.metrics.lux` (the ambient
  sensor), not from the card's brightness setting.
- The scatter is fed by `ns_xy`, which turns each status poll into
  `{ x: brightness.percent, y: lux }`. `x` is the brightness **read back from
  the card** (`0x02000001`), not the slider value.
- Points are split into two series: `manual` (auto-brightness off) and
  `auto-bright` (the card was in control when the point was taken).
- On an MCTRL300 that register is the only brightness value: with auto-bright
  on at constant light, setting 10/50/100 % reads back 26/128/255, i.e. the
  card applies the set-point and exposes no separate "post-auto" number. If a
  future card does compute one internally, it will show up in this same
  register and the plot follows automatically.
- The auto-brightness switch is fed back from `status.autoBrightness`
  (`ns_absync`), so it always shows the card's actual state.
- The status node emits the full object on `msg.payload`; the DB/log side can
  forward that straight to the supervisor over MQTT or TCP.
- Brightness and test patterns are broadcast-ish: the slider affects the whole
  wall, patterns go to every configured port.
