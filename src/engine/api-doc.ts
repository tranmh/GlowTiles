import { LAYOUT_LIMITS } from './layout.js';

/**
 * Plain-text reference for writing patterns, meant for LLMs (the server puts it in the MCP
 * instructions). tests/engine.test.ts checks that every Wall method and helper is mentioned.
 */
export const WALL_API_DOC = `GLOWTILES WALL
A wall of 1-${LAYOUT_LIMITS.maxPanels} light panels: hexagons, triangles, squares and light bars. Each panel shows ONE colour, except light bars
(2 zones, one per half) and elements-hexagon (6 zones at its corners, WHITE ONLY: colours become warm to cool white).
A zone is the smallest thing that can be lit, so the picture has few, large pixels at irregular positions.

COORDINATES
The origin (0, 0) is the middle of the wall. x runs to the right, y runs UP. The longer side of the wall reaches from -1 to 1,
the shorter one from -wall.halfHeight to wall.halfHeight (or halfWidth). wall.unit is the typical distance between zones.
The user can rearrange the panels at any time, so never rely on zone numbers or a certain number of panels:
compute each colour from the position of the zone, and give sizes in multiples of wall.unit.

COLOURS
Everywhere a colour is expected: [r,g,b] with 0-255 each, "#rrggbb", or a name (red, green, blue, white,
black, yellow, cyan, magenta, orange, purple, violet, pink, gold, lime, teal, turquoise, navy, brown, gray).
Black is off. An invalid colour throws an error.

PATTERN CODE
You write the BODY of this function in plain JavaScript (no imports, no wrapper function):
  render(wall, t, dt, state, params)
It runs about 30 times per second and draws the current frame.
  t       seconds since the start; dt: seconds since the previous call. Derive all motion from t and dt.
  state   an object that starts as {} and persists between frames, for particles, counters etc.
  params  the parameter values, if the pattern declares parameters; otherwise {}
The image PERSISTS between frames. Start with wall.clear() for a fresh image or wall.fade(...) for trails;
wall.paint() with a colour for every zone needs neither.
Do not use timers, DOM, network or endless loops.

LOOKING GOOD ON A WALL
- Think of light, not of drawings: gradients, waves, pulses, glows and drifting colours look best. Fine shapes and text do not work.
- Move slowly and softly. A feature narrower than about 2 units flickers from panel to panel instead of gliding.
- Use contrast: deep, dark areas make the bright ones glow. A few related colours look better than all of them.

WALL PROPERTIES
  wall.zones        list of { index, x, y, r, angle, panel, shape }; r is the distance from the middle, angle its direction in radians,
                    panel the index in wall.panels
  wall.panels       list of { index, id, shape, x, y, zones, neighbours }; zones and neighbours are lists of indexes
  wall.size         number of zones
  wall.halfWidth, wall.halfHeight, wall.unit
  wall.data         raw values, 3 per zone, 0-255

WALL METHODS (drawing methods return the wall, so calls can be chained)
  wall.paint((zone, index) => color)        the main tool: a colour for every zone; return nothing to leave a zone as it is
  wall.set(index, color)                    set one zone
  wall.setPanel(panelIndex, color)          set all zones of a panel
  wall.get(index)                           read a zone as [r,g,b]
  wall.add(index, color, k=1)               add light, saturating at 255
  wall.max(index, color)                    keep the brighter value per channel
  wall.dot(x, y, radius, color)             soft glowing spot: full light within radius, fading out over one unit beyond
  wall.line(x0, y0, x1, y1, color, width=unit)   soft stroke
  wall.ring(x, y, radius, color, width=unit)     soft circle outline
  wall.clear()                              all zones off
  wall.fill(color)                          all zones one colour
  wall.fade(f)                              multiply all zones by f (0-1); use Math.exp(-k*dt), k = 1 (long trail) to 8 (short)
  wall.nearest(x, y)                        the zone nearest to a point

HELPERS IN SCOPE
  hsv(h, s=1, v=1)          colour from hue; ALL inputs are 0-1 (hue 0 red, 0.33 green, 0.67 blue; wraps)
  mix(a, b, k)              blend two colours, k 0-1
  scale(color, k)           change the brightness of a colour
  palette(name, u, base)    colour at u (0-1, wraps) from: rainbow, ocean, fire, sunset, neon, forest, ice, aurora, candy, base
  noise3(x, y, z)           smooth noise, about -1 to 1; e.g. noise3(zone.x * 1.5, zone.y * 1.5, t * 0.3)
  rand(), rand(max), rand(min, max)   random float; randInt(n): random integer 0 to n-1
  clamp(v, lo=0, hi=1), lerp(a, b, k), TAU (2*pi), and the standard Math object

EXAMPLES
Sunset clouds drifting to the left:
  wall.paint((z) => {
    const cloud = 0.5 + 0.7 * noise3(z.x * 1.4 + t * 0.15, z.y * 2.2, t * 0.08);
    return scale(palette("sunset", 0.25 * z.y + 0.3 + 0.1 * cloud), 0.12 + 0.88 * clamp(cloud) ** 1.5);
  });
Sparks that jump from panel to panel and leave trails:
  wall.fade(Math.exp(-2.5 * dt));
  state.sparks ??= Array.from({ length: 4 }, () => ({ at: randInt(wall.panels.length), hue: rand(), due: 0 }));
  for (const s of state.sparks) {
    if (t >= s.due) {
      const next = wall.panels[s.at].neighbours;
      s.at = next.length ? next[randInt(next.length)] : randInt(wall.panels.length);
      s.due = t + 0.18;
    }
    wall.setPanel(s.at, hsv(s.hue, 0.8));
  }
`;
