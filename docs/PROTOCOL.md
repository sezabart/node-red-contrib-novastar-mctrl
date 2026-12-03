# NovaStar MCTRL serial protocol

What this library implements, and what has actually been verified on hardware.

Test rig: **MCTRL300** (CP2102N USB-UART, `10c4:ea60`) driving one 1000×500 mm
cabinet, on a Banana Pi M5 running Armbian, 115200 8N1.

## Physical link

- CP210x USB-UART bridge, `/dev/ttyUSB0`, **115200 8N1**, no flow control.
- The user must be in `dialout` (or the `udev` rule must relax permissions).
- Only one process may hold the port. NovaLCT/MonitorSite must be closed.
- Some cards (MCTRL600) run at **1 Mbaud**. Use 1048576 (2^20), not 1000000 —
  a 4.6 % mismatch is enough to break reception.

## Frame format

```
 0  1   2    3     4     5     6     7    8 9     10   11   12 13 14 15  16 17   18..      last 2
55 AA [ack][ser] [src] [dst] [dev] [port] [idx]  [io] [--] [  address  ] [len]  [data]   [checksum]
```

| offset | field | meaning |
|---|---|---|
| 0..1 | start | `55 AA` request, `AA 55` response |
| 2 | ack | `0` ok, `1` timeout, `2/3` CRC error, `4` unknown command, `5` invalid address |
| 3 | serial | 1-byte sequence counter, **echoed** in the reply |
| 4 | source | `0xFE` = PC |
| 5 | destination | `0x00` = sending card, `0xFF` = broadcast |
| 6 | device | `0x00` sending card, `0x01` receiving card, `0x02` function card |
| 7 | port | output port, 0-based (`0xFF` = all) |
| 8..9 | index | receiving-card index on the chain, LE16 (`0xFFFF` = all) |
| 10 | io | `0x00` read, `0x01` write |
| 11 | — | reserved, `0` |
| 12..15 | address | register address, LE32 |
| 16..17 | length | bytes to read, or payload length on write, LE16 |
| 18.. | data | payload (write) / reply payload (read) |
| last 2 | checksum | LE16 |

### Checksum

```c
cksum = (0x5555 + sum(frame[2 .. len-2])) & 0xFFFF   // stored little-endian
```

Verified on every reply captured from the hardware.

## Addressing rules (the part that bites)

- **Writes** may be broadcast: `port=0xFF`, `index=0xFFFF`, `destination=0xFF`.
  Brightness broadcasts work and are what NovaLCT sends.
- **Reads cannot be broadcast.** The MCTRL300 answers a broadcast read with
  `ack=5`. Reads need a real `(port, index)`.
- **Brightness is global** but lives on the receiving card, so reading it means
  reading one real card. `getBrightness()` walks ports until one answers.
- **Test patterns are per output port**, with a broadcast card index
  (`port=N, index=0xFFFF`). Sending `port=0xFF` is acked but does **not** show
  the pattern on an MCTRL300.
- A port with **no chain** answers `ack=1` (timeout) to a config-block read.
  Do not treat that as "card present".
- Register reads are paced: one request → wait for the reply → next.

## Register map

`✔` = exercised on the live MCTRL300; `~` = read successfully but the field
decode is inferred; `·` = from NovaStar's SDK address map, untested here.

| Register | Dev | Addr | Len | Meaning |
|---|---|---|---|---|
| Controller model id | 0 | `0x00000002` | 2 | ✔ `1` on MCTRL300 (opaque) |
| Controller serial | 0 | `0x00000016` | 8 | ✔ `00312b0500000067` |
| Screen width | 0 | `0x02000024` | 2 | ✔ `72` px |
| Screen height | 0 | `0x02000026` | 2 | ✔ `144` px |
| Real width | 0 | `0x0200002c` | 2 | ✔ `72` |
| Port width | 0 | `0x02000051` | 2 | ✔ `72` |
| Port height | 0 | `0x02000053` | 2 | ✔ `144` |
| Port offset X | 0 | `0x02000055` | 2 | ✔ `0` |
| Port offset Y | 0 | `0x02000057` | 2 | ✔ `0` |
| Light sensor | 0 | `0x0200000f` | 2 | ✔ `0x8005` → valid, 5 lx |
| Light sensor trigger | 0 | `0x0200003f` | 1 | write `0x3c`, then read above |
| Config block | 1 | `0x02000000` | 256 | ✔ card canvas at data[23..26] |
| Brightness | 1 | `0x02000001` | 1 | ✔ read + write round-trip |
| Test pattern | 1 | `0x02000101` | 1 | ✔ `1` normal, `2..9` patterns |
| Display mode (blackout) | 1 | `0x02001000` | 1 | · `0x00` normal, `0xFF` black |
| Freeze | 1 | `0x02001002` | 1 | · `0x00` unfreeze, `0xFF` freeze |
| Monitor block | 1 | `0x0a000000` | 82 | ~ temperature/voltage |
| Power work state | 1 | `0x14000420` | 2 | ✔ `1` = powered |

### Port geometry areas

The per-port geometry (width / height / offsetX / offsetY, each u16 LE) lives in
one of four address spaces depending on the port index and the card generation:

| ports | base | stride | name |
|---|---|---|---|
| 0–3 | `0x02000051` | 9 | legacy (used by our MCTRL300) |
| 4–7 | `0x020000b1` | 4 | new |
| 8–15 | `0x02000131` | 8 | new16 |
| 16+ | `0x02010241` | 9 | new32 |

| offset | field |
|---|---|
| base + 0 | width (px) |
| base + 2 | height (px) |
| base + 4 | offset X (px) |
| base + 6 | offset Y (px) |

The legacy space returns the real values on the MCTRL300 (`72 / 144 / 0 / 0`);
the `new` space returns `256 / 256` there, so a plausibility check picks the
right one.

**Pixel pitch is not stored anywhere on the card.** Nor is the physical size in
mm. Both are NovaLCT project data, so they are configuration only
(`device.config.pitchMm`) and are never emitted by `getStatus()`. Physical size
is available on demand via `getPhysicalSize()`, which returns
`source: 'derived'` so nobody mistakes it for a measurement.

### Ambient light sensor

Two-step exchange on the sending card (device type 0):

| step | direction | register | length | data |
|---|---|---|---|---|
| trigger | write | `0x0200003f` | 1 | `0x3c` |
| read | read | `0x0200000f` | 2 | u16 LE |

`bit 15` = sensor present/valid, low 15 bits = lux. Verified live:
`0x8023` → 35 lx, `0x8005` → 5 lx.

### TCP transport

Controllers with Ethernet (MCTRL660, VX class) accept the **same frames** on
TCP port 5200. No extra framing, no escaping. `TcpTransport` reuses the shared
request/reply queue.

### Identity and health registers

| Register | Dev | Addr | Len | Meaning |
|---|---|---|---|---|
| MCU program info | 0 | `0x04000000` | 256 | ✔ ASCII `2022.12.12 MCTRL300 V4.7.10.0.STD` |
| FPGA program info | 0 | `0x04100000` | 256 | ✔ ASCII `2020.09.07 MCTRL300 V4.7.8.0` |
| Cards in port | 0 | `0x03100000 + port*32` | 2 | ✔ u16; over-reports `1` on an empty port |
| Cabinet ID | 1 | `0x03000680` | 67 | ✔ opaque block, partly ASCII |
| Point table size | 1 | `0x0200001d` | 2 | ✔ `96` (correction table capacity, not a defect count) |
| Auto-brightness | 0 | `0x0a000000` | 1 | ✔ `0` off; write `125` = on, `255` = off |
| Colour gains | 1 | `0x020001e3` | 4 | ✔ `f0 f0 f0 00` (R, G, B, pad) |
| Scan mode | 1 | `0x0200000d` | 1 | ✔ `1` = static, `N` = 1/N |
| Preset | 0 | `0x0a000002` | 1 | ✔ read `1`; write 1..26 to recall |
| Input status | 0 | `0x02000017` | 1 | ✔ `1` = DVI signal present |
| Low delay | 0 | `0x02000074` | 1 | ✘ returns `0xff` |
| Save parameters | 0 | `0x01000001` | 1 | ✘ no reply on MCTRL300 |
| Working hours | 0 | `0x0a000020` | 32 | ✘ all zeros |

The firmware blocks are the only way to identify the model: `ControllerModelId`
(`0x00000002`) just returns `1`.

Auto-brightness (`0x0A000000`) is the "curve inside the MCTRL" that this card
actually offers: with it enabled the sender adjusts global brightness from its
ambient sensor without any host involvement. There is **no** lux→brightness
curve table exposed, and the gamma tables (`0x0E300000`, `0x0E000000`) return
no reply at all.

### Not supported on MCTRL300

These all return `0xff` / `0xffff` (NovaStar's "no such register"):

`0x02000008` field-rate mode, `0x02000009` set field rate,
`0x0200001c` / `0x0200001e` DVI field rate,
`0x0c00004a` / `0x0c00004c` DVI resolution,
`0x0c00004e` / `0x0c00004f` DVI rows/cols,
`0x0e300000` gamma table, `0x0e000000` 12-bit gamma.

**There is no frame-rate control** on this card. It is a sink: whatever the
source outputs (e.g. 1080p60 from a Pi) is what it receives.

Frames carry at most 256 payload bytes, so `read()` splits longer reads into
consecutive 256-byte requests (address + 256 each time) and concatenates them.

## Test patterns

| value | pattern |
|---|---|
| 1 | normal (live video) |
| 2 | red |
| 3 | green |
| 4 | blue |
| 5 | white |
| 6 | horizontal lines |
| 7 | vertical lines |
| 8 | diagonal lines |
| 9 | grayscale |

## Monitor block (experimental)

82 bytes from `0x0a000000`. Current decode, confirmed only numerically:

| bytes | meaning | observed |
|---|---|---|
| 0 | flags | `0x80` |
| 1..2 | temperature, LE16, tenths? | `50` → 25.0 °C, `56` → 28.0 °C |
| 3 | voltage, byte | `0xab` (171) → 5.13 V at ×0.03 |

The temperature moved 25 → 28 °C between two reads on a warming cabinet, which
is consistent, but the field offsets have **not** been cross-checked against
NovaLCT. Treat as `experimental` in API output.

## Sources

- Frame layout / checksum: `sarakusha/novastar` (`@novastar/codec`, MIT) —
  protocol facts only, no code copied.
- Register addresses: NovaStar *Central Control Protocol Instructions* v1.5.0
  and the SDK-generated `AddressMapping` from the same MIT project.
- MCTRL300 test-pattern register and addressing: `dietervansteenwegen/
  Novastar_MCTRL300_basic_controller` (GPL-3.0) — register **facts** reproduced
  from its documentation, no code copied.
- Real-world edge cases (empty ports, filler blocks, 1 Mbaud cards):
  `BaoErMan/led-display-tools`.
