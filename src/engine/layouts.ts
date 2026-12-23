/** The ready-made layouts. */
import { attach, boundsOf, collides, nextPanelId, roundTo, translateGroup, type Attachment, type Layout, type Panel } from './layout.js';
import { numberParam, resolveParams } from './params.js';
import type { ShapeId } from './shapes.js';
import type { Params, ParamSpecs } from './types.js';

export interface LayoutPreset {
  id: string;
  name: string;
  description: string;
  params?: ParamSpecs;
  build(params: Record<string, number>): Panel[];
}

/** Collects panels, numbering them. */
class Builder {
  readonly panels: Panel[] = [];

  put(shape: ShapeId, x: number, y: number, rotation = 0): Panel {
    const panel = { id: nextPanelId(this.panels), shape, x: roundTo(x, 2), y: roundTo(y, 2), rotation };
    this.panels.push(panel);
    return panel;
  }

  /** Returns undefined if something is in the way. */
  add(target: Panel, shape: ShapeId, port: number, options: Pick<Attachment, 'ownPort' | 'turn'> = {}): Panel | undefined {
    const panel = attach(target, { id: nextPanelId(this.panels), shape, port, ...options });
    if (collides([panel], this.panels)) return undefined;
    this.panels.push(panel);
    return panel;
  }
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const count = (def: number, min: number, max: number, what: string) => numberParam(def, min, max, 1, what);

const HEX = 115;
const HEX_ROW = HEX * Math.sqrt(3);

function honeycomb(shape: ShapeId, columns: number, rows: number): Panel[] {
  const b = new Builder();
  for (const c of range(columns)) {
    // Every other column is shifted by half a panel; with one panel less it keeps the outline symmetrical.
    const n = c % 2 && rows > 1 ? rows - 1 : rows;
    for (const r of range(n)) b.put(shape, c * 1.5 * HEX, (r - (n - 1) / 2) * HEX_ROW + (c % 2 && rows === 1 ? HEX_ROW / 2 : 0));
  }
  return b.panels;
}

/** Hexagons around a centre, `rings` deep. */
function rosette(shape: ShapeId, rings: number): Panel[] {
  const b = new Builder();
  for (let q = -rings; q <= rings; q++) {
    for (let r = -rings; r <= rings; r++) if (Math.abs(q + r) <= rings) b.put(shape, q * 1.5 * HEX, (r + q / 2) * HEX_ROW);
  }
  return b.panels;
}

const HEART = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];

export const LAYOUT_PRESETS: readonly LayoutPreset[] = [
  {
    id: 'honeycomb',
    name: 'Honeycomb',
    description: 'Hexagons in columns',
    params: { columns: count(9, 1, 16, 'Columns'), rows: count(5, 1, 12, 'Hexagons in the taller columns') },
    build: ({ columns, rows }) => honeycomb('hexagon', columns, rows),
  },
  {
    id: 'rosette',
    name: 'Rosette',
    description: 'A large hexagon made of hexagons',
    params: { rings: count(3, 1, 7, 'Rings around the centre') },
    build: ({ rings }) => rosette('hexagon', rings),
  },
  {
    id: 'flower',
    name: 'Flower',
    description: 'Hexagons, triangles and mini triangles in a six-pointed blossom',
    build: () => {
      const b = new Builder();
      const centre = b.put('hexagon', 0, 0);
      // Port i of every hexagon faces the same way, so port i of petal i points away from the centre.
      const petals = range(6).map((i) => b.add(centre, 'hexagon', i)!);
      petals.forEach((petal, i) => {
        b.add(petal, 'triangle', i);
        b.add(petal, 'mini-triangle', (i + 1) % 6);
        b.add(petal, 'mini-triangle', (i + 5) % 6);
      });
      return b.panels;
    },
  },
  {
    id: 'mosaic',
    name: 'Triangle mosaic',
    description: 'Triangles in rows, pointing up and down in turn',
    params: { columns: count(11, 1, 20, 'Triangles per row'), rows: count(4, 1, 10, 'Rows') },
    build: ({ columns, rows }) => {
      const b = new Builder();
      const height = 115 * Math.sqrt(3);
      for (const r of range(rows)) {
        for (const c of range(columns)) {
          const up = (r + c) % 2 === 0;
          b.put('triangle', c * 115, -r * height + (up ? height / 3 : (2 * height) / 3), up ? 0 : 180);
        }
      }
      return b.panels;
    },
  },
  {
    id: 'grid',
    name: 'Canvas grid',
    description: 'Squares in rows and columns',
    params: { columns: count(10, 1, 16, 'Columns'), rows: count(6, 1, 12, 'Rows') },
    build: ({ columns, rows }) => {
      const b = new Builder();
      for (const r of range(rows)) for (const c of range(columns)) b.put('square', c * 150, -r * 150);
      return b.panels;
    },
  },
  {
    id: 'heart',
    name: 'Heart',
    description: 'A heart made of squares',
    build: () => {
      const b = new Builder();
      HEART.forEach((row, r) => [...row].forEach((cell, c) => cell === 'X' && b.put('square', c * 150, -r * 150)));
      return b.panels;
    },
  },
  {
    id: 'mountains',
    name: 'Mountain range',
    description: 'Large triangles of the original Light Panels piled up to a chain of peaks',
    build: () => {
      const b = new Builder();
      const height = 120 * Math.sqrt(3);
      // Each peak is a large triangle of `rows` rows; where two of them cross, the panels are shared.
      const taken = new Set<string>();
      for (const [left, rows] of [[0, 3], [4, 5], [10, 3], [14, 2]]) {
        for (const r of range(rows)) {
          for (let c = left + r; c < left + 2 * rows - 1 - r; c++) {
            if (taken.has(`${c} ${r}`)) continue;
            taken.add(`${c} ${r}`);
            const up = (r + c) % 2 === 0;
            b.put('light-panel', c * 120, r * height + (up ? height / 3 : (2 * height) / 3), up ? 0 : 180);
          }
        }
      }
      return b.panels;
    },
  },
  {
    id: 'ribbon',
    name: 'Ribbon',
    description: 'Large triangles in a winding band',
    build: () => {
      const b = new Builder();
      let last = b.put('light-panel', 0, 0);
      // Turning left and right in turn goes straight on; the same side twice bends the band.
      for (const side of 'LRLLRLRRLRLLRLRRLR') last = b.add(last, 'light-panel', side === 'L' ? 1 : 2) ?? last;
      return b.panels;
    },
  },
  {
    id: 'star',
    name: 'Star',
    description: 'Light bars as the spokes, the rim and the points of a star',
    build: () => {
      const b = new Builder();
      const first = b.put('line', 158, 0);
      const spokes = [first, ...range(5).map((i) => b.put('line', 158 * Math.cos(((i + 1) * Math.PI) / 3), 158 * Math.sin(((i + 1) * Math.PI) / 3), (i + 1) * 60))];
      for (const spoke of spokes) {
        // Port 0 is the outer end.
        b.add(spoke, 'line', 0, { ownPort: 1, turn: 120 });
        b.add(spoke, 'line', 0, { ownPort: 1, turn: 60 });
        b.add(spoke, 'line', 0, { ownPort: 1, turn: -60 });
      }
      return b.panels;
    },
  },
  {
    id: 'lattice',
    name: 'Lattice',
    description: 'Light bars in a row of open hexagons',
    params: { cells: count(4, 1, 8, 'Number of hexagons') },
    build: ({ cells }) => {
      const b = new Builder();
      const side = 316;
      const width = side * Math.sqrt(3);
      const bar = (x0: number, y0: number, x1: number, y1: number) =>
        b.put('line', (x0 + x1) / 2, (y0 + y1) / 2, Math.round((Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI + 360) % 360);
      for (const i of range(cells)) {
        const x = i * width;
        bar(x, side / 2, x + width / 2, side);
        bar(x + width / 2, side, x + width, side / 2);
        bar(x, -side / 2, x + width / 2, -side);
        bar(x + width / 2, -side, x + width, -side / 2);
        bar(x, -side / 2, x, side / 2);
      }
      bar(cells * width, -side / 2, cells * width, side / 2);
      return b.panels;
    },
  },
  {
    id: 'elements',
    name: 'Elements',
    description: 'Wood-look hexagons that glow in warm to cool white only',
    params: { columns: count(5, 1, 10, 'Columns'), rows: count(3, 1, 7, 'Hexagons in the taller columns') },
    build: ({ columns, rows }) => honeycomb('elements-hexagon', columns, rows),
  },
  {
    id: 'mixed',
    name: 'Mixed wall',
    description: 'All families together: hexagons, triangles, squares, light bars and Elements',
    build: () => {
      const b = new Builder();
      const centre = b.put('elements-hexagon', 0, 0);
      const ring = range(6).map((i) => b.add(centre, 'hexagon', i)!);
      // Ports of a hexagon: 0 upper right, 1 top, 2 upper left, 3 lower left, 4 bottom, 5 lower right.
      b.add(ring[1], 'triangle', 1);
      b.add(ring[4], 'triangle', 4);
      for (const [i, side] of [[0, 0], [2, 2], [3, 3], [5, 5]]) b.add(ring[i], 'mini-triangle', side);
      for (const [upper, lower, out] of [[0, 5, 0], [2, 3, 2]]) {
        // Bars lead from the ring to a group of squares and a large triangle on each side.
        const bar = b.add(ring[upper], 'line', out === 0 ? 5 : 3, { ownPort: 1 })!;
        const square = bar && b.add(bar, 'square', 0, { turn: out === 0 ? 60 : -60 });
        if (square) {
          for (const port of [0, 1, 2, 3]) {
            const next = b.add(square, 'square', port);
            if (next && port === 2) b.add(next, 'light-panel', 2);
          }
        }
        b.add(ring[lower], 'line', out === 0 ? 5 : 3, { ownPort: 1 });
      }
      return b.panels;
    },
  },
];

export const getLayoutPreset = (id: string): LayoutPreset | undefined => LAYOUT_PRESETS.find((p) => p.id === id);

/** A preset with the given params; the rest have their defaults. The middle of the wall is at the origin. */
export function buildPreset(preset: LayoutPreset, params: Params = {}): Layout {
  const panels = preset.build(resolveParams(preset.params, params) as Record<string, number>);
  const b = boundsOf(panels);
  return { id: preset.id, name: preset.name, params, panels: translateGroup(panels, -(b.minX + b.maxX) / 2, -(b.minY + b.maxY) / 2) };
}

export const defaultLayout = (): Layout => buildPreset(LAYOUT_PRESETS[0]);
