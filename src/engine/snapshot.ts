import { clamp, toHex } from './color.js';
import { boundsOf, contains, outlineOf, toWall, zonesOf, type Layout } from './layout.js';

/** Channel values below this count as off in text, above BRIGHT as bright. */
const VISIBLE = 10;
const BRIGHT = 110;
/** Panels up to this number are also listed one by one. */
const MAX_LISTED = 40;
const MAX_COLUMNS = 72;
const MAX_ROWS = 34;
/** A character is about twice as high as wide. */
const ASPECT = 2;

/** Counts the zones that are not completely off. */
export function litCount(frame: Uint8Array): number {
  let n = 0;
  for (let o = 0; o < frame.length; o += 3) if (frame[o] | frame[o + 1] | frame[o + 2]) n++;
  return n;
}

/** One character for a colour: '.' = off, upper case = bright, lower case = dim. */
function colorChar(r: number, g: number, b: number): string {
  const v = Math.max(r, g, b);
  if (v < VISIBLE) return '.';
  const min = Math.min(r, g, b);
  let c: string;
  if (min > v * 0.65) {
    c = 'W';
  } else {
    const d = v - min;
    const h = v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
    // Hue sextants, with orange split off between red and yellow.
    c = h < 0.25 || h >= 5.5 ? 'R' : h < 0.75 ? 'O' : h < 1.5 ? 'Y' : h < 2.5 ? 'G' : h < 3.5 ? 'C' : h < 4.5 ? 'B' : 'M';
  }
  return v >= BRIGHT ? c : c.toLowerCase();
}

/**
 * Renders a frame as text for a reader without eyes: the wall as a map of characters, and the colour of
 * every panel if there are not too many.
 */
export function renderAscii(frame: Uint8Array, { panels }: Pick<Layout, 'panels'>): string {
  const b = boundsOf(panels);
  const width = b.maxX - b.minX;
  const height = b.maxY - b.minY;
  const cell = Math.max(width / MAX_COLUMNS, height / (MAX_ROWS * ASPECT), 6);
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / (cell * ASPECT));
  const grid = Array.from({ length: rows }, () => Array<string>(columns).fill(' '));

  let index = 0;
  const colorAt = (zone: number) => [frame[zone * 3], frame[zone * 3 + 1], frame[zone * 3 + 2]] as [number, number, number];
  const list: string[] = [];
  for (const panel of panels) {
    const outline = outlineOf(panel);
    const zones = zonesOf(panel);
    const first = index;
    index += zones.length;
    const plot = (x: number, y: number) => {
      const column = clamp(Math.floor((x - b.minX) / cell), 0, columns - 1);
      const row = clamp(Math.floor((b.maxY - y) / (cell * ASPECT)), 0, rows - 1);
      const distances = zones.map((z) => Math.hypot(z.x - x, z.y - y));
      grid[row][column] = colorChar(...colorAt(first + distances.indexOf(Math.min(...distances))));
    };
    if (panel.shape === 'line') {
      // Thinner than a character, so points along the bar are drawn instead of its area.
      for (let i = 0; i <= 40; i++) {
        const p = toWall(panel, { x: (i / 40 - 0.5) * 270, y: 0 });
        plot(p.x, p.y);
      }
    } else {
      const xs = outline.map((p) => p.x);
      const ys = outline.map((p) => p.y);
      const from = (v: number, step: number, start: number) => start + (Math.floor((v - start) / step) + 0.5) * step;
      for (let x = from(Math.min(...xs), cell, b.minX); x <= Math.max(...xs); x += cell) {
        for (let y = b.maxY - (Math.floor((b.maxY - Math.max(...ys)) / (cell * ASPECT)) + 0.5) * cell * ASPECT; y >= Math.min(...ys); y -= cell * ASPECT) {
          if (contains(outline, { x, y })) plot(x, y);
        }
      }
      for (const z of zones) plot(z.x, z.y);
    }
    list.push(`${panel.id}: ${zones.map((_, i) => toHex(colorAt(first + i))).join(' ')}`);
  }

  const out = [
    `Lit: ${litCount(frame)} of ${index} zones on ${panels.length} panels`,
    '. off  R red  O orange  Y yellow  G green  C cyan  B blue  M magenta/purple  W white (lower case = dim), blank = no panel',
    '',
    ...grid.map((row) => row.join('').trimEnd()),
  ];
  if (panels.length <= MAX_LISTED) out.push('', 'Colours by panel id (one per zone):', list.join(', '));
  return out.join('\n');
}
