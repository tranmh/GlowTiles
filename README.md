# GlowTiles

A software wall of Nanoleaf-style light panels, shown in the browser: hexagons, triangles, squares, light bars and
wood-look Elements, freely combined on one wall. It comes with 20 animations, a shuffle mode for patterns and layouts, 12 layouts,
an editor to arrange the panels by hand, and an MCP server, so that you can ask Claude for anything else
("build a tree from triangles", "make it look like a thunderstorm at sea", "a slow sunset, only on the hexagons").

It is purely virtual: no Nanoleaf hardware is needed, and none is controlled. The project is not affiliated with Nanoleaf.
It is the sibling of GlowGrid, a software LED cube, and both can run at the same time.

<p align="center"><img src="docs/screenshots/viewer.jpg" width="800" alt="The viewer with a mixed wall and the control panel"></p>

**Contents:** [Quick start](#quick-start) · [The viewer](#the-viewer) · [Built-in patterns](#the-20-built-in-patterns) ·
[Panels and layouts](#panels-and-layouts) · [Using it with Claude (MCP)](#using-it-with-claude-mcp) ·
[Writing your own patterns](#writing-your-own-patterns) · [Settings](#settings) ·
[Access from other machines](#access-from-other-machines) · [Security](#security) · [Limits](#limits) · [Development](#development)

## Quick start

Requires Node.js 22.12 or newer. (The built server alone runs from 22.8. On older versions it warns at startup, and
rejects many custom patterns as too slow.)

```sh
npm install
npm run build
npm start
```

This opens the viewer at <http://127.0.0.1:3839/>. Pick a pattern and a layout there, or
[connect Claude](#using-it-with-claude-mcp) and ask for one. All open pages and all MCP clients control the same wall.

## The viewer

Drag to move the wall, scroll or pinch to zoom. The panel on the right, which the button in the corner hides, contains:

- **Patterns** and **Saved patterns**: click one to play it. Saved patterns can be deleted here.
- **Parameters** of the running pattern, such as its palette. *Reset* restores the defaults.
- **Layout**: ready-made and saved arrangements, *Edit* and *Save as…*.
- **Speed** (0 pauses), **Brightness**, and **Base colour**, which every pattern with a colour parameter uses unless
  that is set separately.
- **Shuffle**, with what to **Change**, what to **Choose from** and **Change every**.
- **Reset view**, and **Blackout**, which turns all panels off.

Add `?fps` to the address to see the frame rate.

### Shuffle

Shuffle changes the wall at random after a while. A countdown shows when.

- **Change**: patterns (the default), layouts, or both at the same moment.
- **Choose from**: presets (the default), which are the built-in patterns and layouts, your saved ones, or both. This
  applies to patterns and layouts alike.

- It is on when the server starts and changes every 30 seconds; 5 seconds to 10 minutes are possible.
- Patterns and layouts have their default parameters, and the same one never comes twice in a row. If there is no other to
  choose, for example because nothing is saved, the current one stays.
- Clicking a pattern, a saved one included, restarts the countdown; shuffle stays on.
- Changing the interval or switching shuffle on also restarts the countdown. At speed 0 it stands still.
- Blackout, and everything that is shown through MCP, switches shuffle off, so that it stays until something else is requested.
- A layout that is not saved is never replaced, because it would be lost. The panel says so; save it to let shuffle go on.
- While shuffle changes layouts, choosing one restarts the countdown, and editing one or changing it through MCP switches
  shuffle off. Otherwise layout changes leave shuffle and its countdown alone.

## The 20 built-in patterns

<table>
  <tr>
    <td width="25%" valign="top"><img src="docs/screenshots/color-flow.jpg" width="200" alt="Colour flow"><br><b>Colour flow</b><br>A gradient drifts across the wall and slowly turns its direction</td>
    <td width="25%" valign="top"><img src="docs/screenshots/aurora.jpg" width="200" alt="Aurora"><br><b>Aurora</b><br>Curtains of green and violet light sway over a dark sky</td>
    <td width="25%" valign="top"><img src="docs/screenshots/plasma.jpg" width="200" alt="Plasma"><br><b>Plasma</b><br>Soft clouds of flowing colour with glowing seams</td>
    <td width="25%" valign="top"><img src="docs/screenshots/ocean-waves.jpg" width="200" alt="Ocean waves"><br><b>Ocean waves</b><br>Swells roll through the deep blue with foam on their crests</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><img src="docs/screenshots/ripple.jpg" width="200" alt="Ripple"><br><b>Ripple</b><br>Rings spread from random panels like drops on a pond</td>
    <td width="25%" valign="top"><img src="docs/screenshots/rain.jpg" width="200" alt="Rain"><br><b>Rain</b><br>Drops run down the wall and splash at the lower edge</td>
    <td width="25%" valign="top"><img src="docs/screenshots/fire.jpg" width="200" alt="Fire"><br><b>Fire</b><br>Flames lick upwards from the lower edge, with embers above the tips</td>
    <td width="25%" valign="top"><img src="docs/screenshots/lava-lamp.jpg" width="200" alt="Lava lamp"><br><b>Lava lamp</b><br>Large warm blobs rise, merge and sink again</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><img src="docs/screenshots/fireworks.jpg" width="200" alt="Fireworks"><br><b>Fireworks</b><br>Rockets climb and burst into sparks that sink and fade</td>
    <td width="25%" valign="top"><img src="docs/screenshots/thunderstorm.jpg" width="200" alt="Thunderstorm"><br><b>Thunderstorm</b><br>Lightning branches from panel to panel out of dark, drifting clouds</td>
    <td width="25%" valign="top"><img src="docs/screenshots/twinkle.jpg" width="200" alt="Twinkle"><br><b>Twinkle</b><br>Stars flare up at random places and fade into the night</td>
    <td width="25%" valign="top"><img src="docs/screenshots/fireflies.jpg" width="200" alt="Fireflies"><br><b>Fireflies</b><br>Warm points wander about and gradually blink in step</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><img src="docs/screenshots/breathing.jpg" width="200" alt="Breathing"><br><b>Breathing</b><br>The whole wall swells and fades calmly, starting from its middle</td>
    <td width="25%" valign="top"><img src="docs/screenshots/heartbeat.jpg" width="200" alt="Heartbeat"><br><b>Heartbeat</b><br>A lub-dub pulse runs from the middle outwards</td>
    <td width="25%" valign="top"><img src="docs/screenshots/comet.jpg" width="200" alt="Comet"><br><b>Comet</b><br>Bright heads with long tails circle the wall</td>
    <td width="25%" valign="top"><img src="docs/screenshots/snake.jpg" width="200" alt="Snake"><br><b>Snake</b><br>A snake hunts for food from panel to panel and grows until it is stuck</td>
  </tr>
  <tr>
    <td width="25%" valign="top"><img src="docs/screenshots/spread.jpg" width="200" alt="Spread"><br><b>Spread</b><br>A colour infects neighbour after neighbour until the next one takes over</td>
    <td width="25%" valign="top"><img src="docs/screenshots/kaleidoscope.jpg" width="200" alt="Kaleidoscope"><br><b>Kaleidoscope</b><br>Mirrored segments of colour turn, open and close</td>
    <td width="25%" valign="top"><img src="docs/screenshots/equalizer.jpg" width="200" alt="Equalizer"><br><b>Equalizer</b><br>Spectrum bars with falling peaks dance to an imaginary beat</td>
    <td width="25%" valign="top"><img src="docs/screenshots/sunrise.jpg" width="200" alt="Sunrise"><br><b>Sunrise</b><br>Night, dawn, day and dusk pass over the wall</td>
  </tr>
</table>

All have a colour and further settings of their own, most of them a palette. They work on every layout.

## Panels and layouts

| Shape | Product family | Size | Light |
|---|---|---|---|
| `hexagon` | Shapes | side 115 mm | one colour |
| `triangle`, `mini-triangle` | Shapes | side 230 mm, 115 mm | one colour |
| `square` | Canvas | side 150 mm | one colour |
| `light-panel` | Light Panels | side 240 mm | one colour |
| `line` | Lines | 278 mm long | two zones, one per half |
| `elements-hexagon` | Elements | side 115 mm | six zones at the corners, warm to cool white only |

The sizes of Light Panels, Lines and Elements are approximate. All families can be attached to each other here; the real
products cannot. Text is not legible with one colour per panel, so there is no scrolling text.

<p align="center"><img src="docs/screenshots/layouts.jpg" width="800" alt="The twelve built-in layouts"></p>

There are 12 layouts: `honeycomb`, `rosette`, `flower`, `mosaic`, `grid`, `heart`, `mountains`, `ribbon`, `star`, `lattice`, `elements`, `mixed`. For
`honeycomb`, `rosette`, `mosaic`, `grid`, `lattice`, `elements` the size can be set.

### The editor

<p align="center"><img src="docs/screenshots/editor.jpg" width="800" alt="The editor: a new hexagon is about to be attached to a mixed wall"></p>

*Edit* opens a toolbar with all shapes. It works with mouse and touch, and the animation goes on meanwhile.

- **Add**: drag a shape onto the wall, or click it to attach it at a free place, preferably at the selected panel.
- **Move**: drag a panel. Near another one it snaps to its edge and turns to fit. Hold `Alt` to place it freely.
- **Turn**: `R`, `Shift+R` or the wheel while dragging, or *Turn* for what is selected.
- **Select several**: `Shift`+click, `Shift`+drag a frame, or `Ctrl+A`; they then move together. The arrow keys nudge the selection.
- **Delete** with `Del`, **undo** and **redo** with `Ctrl+Z` and `Ctrl+Shift+Z`.

Overlapping positions are shown in red and refused. The wall survives a restart of the server; *Save as…* keeps it under a
name as well, so that you can come back to it after choosing another layout.

## Using it with Claude (MCP)

### stdio (Claude Code starts the server)

The repository contains a `.mcp.json`, so after `npm install && npm run build` it is enough to start
`claude` in the project folder and approve the `glowtiles` server. It runs the built server
(`dist/server/index.js --stdio`), so rebuild after changing the code. To use the wall from any folder:

```sh
claude mcp add --scope user glowtiles -- node /path/to/GlowTiles/dist/server/index.js --stdio
```

The stdio process also serves the viewer and the HTTP endpoint. If a GlowTiles server is already running
on the port, it forwards its tool calls there instead, so there is always one wall. If that server stops,
the stdio process takes over at the next tool call; what was playing is lost, the layout and everything saved are kept.

### HTTP

With `npm start` running, any client that supports MCP over Streamable HTTP can connect:

```sh
claude mcp add --transport http glowtiles http://127.0.0.1:3839/mcp
```

### HTTPS

```sh
npm run cert      # self-signed certificate for localhost in certs/, needs openssl
export GLOWTILES_TLS_CERT=certs/localhost-cert.pem GLOWTILES_TLS_KEY=certs/localhost-key.pem
npm start         # now https://localhost:3839/, and wss for the viewer
```

Clients must trust the certificate. For Claude Code:

```sh
claude mcp add --transport http glowtiles https://localhost:3839/mcp
NODE_EXTRA_CA_CERTS=/path/to/GlowTiles/certs/localhost-cert.pem claude
```

The browser shows a warning that you have to accept once, unless you add the certificate to its trust store.

A stdio process that forwards to a server with HTTPS or a token needs the same `GLOWTILES_TLS_*` and
`GLOWTILES_TOKEN` variables. With HTTPS it accepts exactly that certificate.

### Tools

| Tool | Purpose |
|---|---|
| `list_patterns` | Built-in and saved patterns with their params |
| `play_pattern` | Start a pattern by `id`, optionally with `params` |
| `set_options` | `speed`, `brightness`, base `color`, `shuffle`, `shuffleSeconds`, `shuffleWhat`, `shuffleFrom`; also `params` of the running pattern. Nothing restarts |
| `create_pattern` | Write a new animation in JavaScript. It is tried out first, and errors are returned; `save: true` keeps it |
| `delete_pattern` | Delete a saved pattern |
| `set_panels` | Static colours by panel, or by `zone` of a panel; `keep: true` adds to the current ones |
| `show_frames` | Play explicit frames of panel colours at a given `fps`, looping or once |
| `clear` | All panels off |
| `list_layouts` | Built-in and saved layouts with their params |
| `get_layout` | The panels with their positions, neighbours and free ports |
| `set_layout` | Use a layout by `id`, or build one from a list of `panels`; `save_as` keeps it |
| `edit_layout` | Add, move, turn and remove panels: all of the changes or, if one is impossible, none |
| `delete_layout` | Delete a saved layout |
| `get_snapshot` | What is playing, the time to the next shuffle change, errors from the viewer, and one frame as text, so that Claude can check its work |
| `get_viewer_url` | Address of the viewer, including the token if there is one |

New panels are placed either by `x`, `y` (millimetres, y up) and `rotation` (degrees counter-clockwise), or without any
calculation by `attachTo` and `port`, the number of an edge or end of an existing panel:

```json
{ "panels": [
  { "id": "a", "shape": "hexagon" },
  { "id": "b", "shape": "line", "attachTo": "a", "port": 0 },
  { "id": "c", "shape": "square", "attachTo": "b", "port": 0 }
] }
```

## Writing your own patterns

Usually you ask Claude, which calls `create_pattern`. A pattern is the body of a function
`render(wall, t, dt, state, params)` that is called about 30 times per second. This one lets sunset clouds drift to the left:

```js
wall.paint((z) => {
  const cloud = 0.5 + 0.7 * noise3(z.x * 1.4 + t * 0.15, z.y * 2.2, t * 0.08);
  return scale(palette("sunset", 0.25 * z.y + 0.3 + 0.1 * cloud), 0.12 + 0.88 * clamp(cloud) ** 1.5);
});
```

- **Zones** are the smallest things that can be lit: most panels have one, light bars two and Elements six.
- **Coordinates**: the origin is the middle of the wall, x to the right, y up. The longer side reaches from -1 to 1.
  `wall.unit` is the typical distance between zones. The panels can be rearranged at any time, so compute colours from
  positions, not from the numbers of zones.
- **Time**: `t` is the time in seconds since the start, `dt` that since the previous frame. `state` is an object that
  persists between frames, `params` holds the parameter values.
- **The image persists** too, so begin with `wall.clear()`, or with `wall.fade(f)` for trails, unless you paint every zone.
- **Colours** are `[r, g, b]` with 0-255 each, `"#rrggbb"` or a name such as `"red"`.

| Methods of `wall` | |
|---|---|
| `paint` | A colour for every zone, from a function |
| `set`, `setPanel`, `add`, `max`, `get` | One zone or panel: replace, add light, keep the brighter value, read |
| `dot`, `line`, `ring` | Soft shapes at any position |
| `clear`, `fill`, `fade` | The whole wall |
| `nearest` | The zone nearest to a point |

Helpers such as `hsv`, `mix`, `palette`, `noise3`, `rand` and `clamp` are in scope. The complete reference is in
[`src/engine/api-doc.ts`](src/engine/api-doc.ts); MCP clients receive it automatically. `create_pattern` tries the code on the
current layout and on a small mixed one, and rejects it if it is far too slow.

Saved patterns are JSON files in `data/patterns/`, saved layouts in `data/layouts/`. You can add one by hand; the file name must
be the id (lower-case letters, digits and hyphens, not the id of a built-in), and the server reads it when it starts:

```json
{
  "id": "red-spot",
  "name": "Red spot",
  "description": "A spot that can be moved from left to right",
  "code": "wall.clear(); wall.dot(params.pos * wall.halfWidth, 0, wall.unit, 'red');",
  "params": { "pos": { "type": "number", "default": 0, "min": -1, "max": 1, "step": 0.05, "description": "Position" } }
}
```

Param types are `number`, `color`, `select` (with `options`), `boolean` and `text` (with `maxLength`).

## Settings

| Environment variable | Default | |
|---|---|---|
| `GLOWTILES_PORT` | `3839` | Port for viewer, WebSocket and MCP |
| `GLOWTILES_HOST` | `127.0.0.1` | Address to listen on; anything but loopback requires a token |
| `GLOWTILES_TOKEN` | none | Token that clients must send |
| `GLOWTILES_TLS_CERT`, `GLOWTILES_TLS_KEY` | none | PEM files; set both for HTTPS |
| `GLOWTILES_ALLOWED_HOSTS` | none | Further host names, separated by commas, under which the server is reached |
| `GLOWTILES_DATA_DIR` | `data` in the project folder | Where saved patterns and layouts and the current layout are kept |
| `GLOWTILES_NO_OPEN` | none | `1` stops the browser from being opened at start |

## Access from other machines

```sh
export GLOWTILES_HOST=0.0.0.0 GLOWTILES_TOKEN=$(openssl rand -hex 32)
npm start
```

- MCP clients send the token as a header:
  `claude mcp add --transport http glowtiles http://<address>:3839/mcp --header "Authorization: Bearer <token>"`
- Open the viewer as `http://<address>:3839/?token=<token>`. The page removes the token from the address bar and
  remembers it for this browser tab, so reloading works, but a bookmark or a new tab needs the complete address
  again. The page files themselves need no token; without a valid one the page says that it has no access.
- **Without HTTPS, the token and everything else travel unencrypted**, and whoever reads the token can run code
  through MCP. The server allows this, because a reverse proxy may provide the encryption, but logs a warning at
  startup. Set `GLOWTILES_TLS_CERT` and `GLOWTILES_TLS_KEY` unless such a proxy is in front. The certificate from
  `npm run cert` is only valid for localhost, so use one for the real host name.
- Requests are accepted for localhost, `GLOWTILES_HOST`, and the machine's own name and addresses. Add other
  names, for example of a reverse proxy, to `GLOWTILES_ALLOWED_HOSTS`. Browser requests must come from
  GlowTiles's own page.

## Security

Whoever can call the MCP endpoint can run JavaScript in the server process. Custom patterns run in `node:vm`
with a timeout, which catches mistakes such as endless loops, but **`node:vm` is not a security boundary**:
hostile code can break out of it and act with your user's rights. That is acceptable for code from your own
Claude session on your own machine. Do not give the token to people you would not give a shell, and only add
pattern files that you trust.

In the browser, patterns run in a Web Worker. One that shows no frame for 2 seconds is restarted once; if it hangs
again, it is stopped, the wall goes dark and the error is reported to the server.

## Limits

| | |
|---|---|
| Layout | 200 panels, no overlaps |
| `set_panels` | 1200 colours |
| `show_frames` | 1000 frames, 1200 colours per frame, 100,000 colours in total, 0.1 to 60 fps |
| Pattern code | 50,000 characters, 20 params |
| `get_snapshot` | the first 60 seconds of a pattern |
| MCP request over HTTP | 8 MiB |

## Development

```sh
npm run dev         # server from source, restarts on changes
npm run dev:web     # viewer with hot reload on Vite's own port, connected to the server above
npm test
npm run typecheck
npm run build       # viewer and server into dist/
```

`src/engine` is the wall: shapes, layout geometry, drawing API and patterns, without any browser or Node dependency.
`src/server` runs it to test new patterns and take snapshots, `src/web` to show and edit the wall. A new kind of panel is one
entry in `src/engine/shapes.ts`.
