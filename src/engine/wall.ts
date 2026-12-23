import { clamp, resolveColor, type ColorInput, type RGB } from './color.js';
import { boundsOf, contains, neighboursOf, outlineOf, zonesOf, type Layout } from './layout.js';
import { SHAPES, type ShapeId } from './shapes.js';

/** One separately lit part of a panel. Positions are in wall units, see Wall. */
export interface Zone {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  /** Distance from the centre of the wall and direction (radians, counter-clockwise from the right). */
  readonly r: number;
  readonly angle: number;
  /** Index of its panel in `wall.panels`. */
  readonly panel: number;
  readonly shape: ShapeId;
}

export interface WallPanel {
  readonly index: number;
  readonly id: string;
  readonly shape: ShapeId;
  readonly x: number;
  readonly y: number;
  /** Indexes of its zones in `wall.zones`. */
  readonly zones: readonly number[];
  /** Indexes of the panels attached to it. */
  readonly neighbours: readonly number[];
}

/** What a function given to paint() may return. Nothing leaves the zone as it is. */
export type PaintResult = ColorInput | null | undefined | void;

/** Limits a channel to 0-255; NaN becomes 0. */
const light = (v: number): number => (v > 0 ? (v < 255 ? v : 255) : 0);

/** Distance from a point to a segment that starts at (x,y). */
function distanceToSegment(px: number, py: number, x: number, y: number, dx: number, dy: number): number {
  const lengthSquared = dx * dx + dy * dy;
  const k = lengthSquared > 0 ? clamp(((px - x) * dx + (py - y) * dy) / lengthSquared) : 0;
  return Math.hypot(px - x - dx * k, py - y - dy * k);
}

/**
 * The drawing surface: the light zones of a layout.
 *
 * The origin is the middle of the wall, x runs to the right and y up. The unit is half the longer side
 * of the wall, so x and y stay within -1 to 1 whatever the layout. Drawing methods return the wall for
 * chaining. The image persists between frames.
 */
export class Wall {
  readonly zones: readonly Zone[];
  readonly panels: readonly WallPanel[];
  /** The wall reaches from -halfWidth to halfWidth and from -halfHeight to halfHeight; the larger one is 1. */
  readonly halfWidth: number;
  readonly halfHeight: number;
  /** Typical distance between neighbouring zones: the measure for how fine a detail can be. */
  readonly unit: number;
  /** RGB per zone, 0-255 with fractions, so that slow fades stay smooth. */
  readonly data: Float32Array;

  constructor(layout: Pick<Layout, 'panels'>) {
    const { panels } = layout;
    const b = boundsOf(panels);
    const cx = (b.minX + b.maxX) / 2;
    const cy = (b.minY + b.maxY) / 2;
    const half = Math.max(b.maxX - b.minX, b.maxY - b.minY) / 2 || 1;
    this.halfWidth = (b.maxX - b.minX) / 2 / half;
    this.halfHeight = (b.maxY - b.minY) / 2 / half;

    const zones: Zone[] = [];
    const neighbours = neighboursOf(panels);
    this.panels = panels.map((panel, index) => {
      const first = zones.length;
      for (const p of zonesOf(panel)) {
        const x = (p.x - cx) / half;
        const y = (p.y - cy) / half;
        zones.push({ index: zones.length, x, y, r: Math.hypot(x, y), angle: Math.atan2(y, x), panel: index, shape: panel.shape });
      }
      return {
        index,
        id: panel.id,
        shape: panel.shape,
        x: (panel.x - cx) / half,
        y: (panel.y - cy) / half,
        zones: zones.slice(first).map((z) => z.index),
        neighbours: neighbours[index],
      };
    });
    this.zones = zones;
    this.data = new Float32Array(zones.length * 3);

    const nearest = zones.map((a) => Math.min(...zones.map((z) => (z === a ? Infinity : Math.hypot(z.x - a.x, z.y - a.y)))));
    nearest.sort((a, c) => a - c);
    this.unit = zones.length > 1 ? Math.min(1, nearest[Math.floor(nearest.length / 2)]) : 1;
  }

  /** Number of zones. */
  get size(): number {
    return this.zones.length;
  }

  private offset(zone: number): number {
    return Number.isInteger(zone) && zone >= 0 && zone < this.zones.length ? zone * 3 : -1;
  }

  /** Raises the channels of a zone to at least k times the colour. */
  private raise(o: number, c: Readonly<RGB>, k: number): void {
    for (let i = 0; i < 3; i++) this.data[o + i] = Math.max(this.data[o + i], light(c[i] * k));
  }

  /** Sets every zone to what `fn` returns for it. Zones for which it returns nothing stay as they are. */
  paint(fn: (zone: Zone, index: number) => PaintResult): this {
    for (const zone of this.zones) {
      const color = fn(zone, zone.index);
      if (color !== null && color !== undefined) this.set(zone.index, color);
    }
    return this;
  }

  /** Sets one zone. */
  set(zone: number, color: ColorInput): this {
    const c = resolveColor(color);
    const o = this.offset(zone);
    if (o >= 0) for (let i = 0; i < 3; i++) this.data[o + i] = light(c[i]);
    return this;
  }

  /** Sets all zones of a panel. */
  setPanel(panel: number, color: ColorInput): this {
    for (const zone of this.panels[panel]?.zones ?? []) this.set(zone, color);
    return this;
  }

  /** Reads a zone as [r,g,b]. */
  get(zone: number): RGB {
    const o = this.offset(zone);
    return o < 0 ? [0, 0, 0] : [Math.round(this.data[o]), Math.round(this.data[o + 1]), Math.round(this.data[o + 2])];
  }

  /** Adds light to one zone, saturating at 255. */
  add(zone: number, color: ColorInput, k = 1): this {
    const c = resolveColor(color);
    const o = this.offset(zone);
    if (o >= 0) for (let i = 0; i < 3; i++) this.data[o + i] = light(this.data[o + i] + c[i] * k);
    return this;
  }

  /** Keeps the brighter of the current and the given value, per channel. */
  max(zone: number, color: ColorInput): this {
    const c = resolveColor(color);
    const o = this.offset(zone);
    if (o >= 0) this.raise(o, c, 1);
    return this;
  }

  /** Lights the zones near a point: fully within `radius`, fading out over one `unit` beyond it. */
  dot(x: number, y: number, radius: number, color: ColorInput): this {
    return this.brush(color, radius, (z) => Math.hypot(z.x - x, z.y - y));
  }

  /** Straight stroke with soft edges. */
  line(x0: number, y0: number, x1: number, y1: number, color: ColorInput, width = this.unit): this {
    return this.brush(color, width / 2, (z) => distanceToSegment(z.x, z.y, x0, y0, x1 - x0, y1 - y0));
  }

  /** Circle outline with soft edges. */
  ring(x: number, y: number, radius: number, color: ColorInput, width = this.unit): this {
    return this.brush(color, width / 2, (z) => Math.abs(Math.hypot(z.x - x, z.y - y) - radius));
  }

  private brush(color: ColorInput, radius: number, distance: (zone: Zone) => number): this {
    const c = resolveColor(color);
    for (const zone of this.zones) {
      const k = 1 - Math.max(0, distance(zone) - radius) / this.unit;
      if (k > 0) this.raise(zone.index * 3, c, k);
    }
    return this;
  }

  /** Turns every zone off. */
  clear(): this {
    this.data.fill(0);
    return this;
  }

  /** Sets every zone to one colour. */
  fill(color: ColorInput): this {
    return this.paint(() => color);
  }

  /** Multiplies every zone by f (0-1). `fade(Math.exp(-k*dt))` leaves trails that decay at rate k per second. */
  fade(f: number): this {
    const k = clamp(Number(f) || 0);
    for (let i = 0; i < this.data.length; i++) this.data[i] = this.data[i] * k < 0.5 ? 0 : this.data[i] * k;
    return this;
  }

  /** The zone nearest to a point. */
  nearest(x: number, y: number): Zone {
    let best = this.zones[0];
    let distance = Infinity;
    for (const zone of this.zones) {
      const d = Math.hypot(zone.x - x, zone.y - y);
      if (d < distance) [best, distance] = [zone, d];
    }
    return best;
  }
}

/** Warm and cool white of panels that cannot show colours. */
const WARM: RGB = [255, 158, 72];
const NEUTRAL: RGB = [255, 226, 196];
const COOL: RGB = [214, 230, 255];

/** What a white-only panel makes of a colour: its brightness, and warm white for reddish, cool for bluish light. */
export function toWhite(r: number, g: number, b: number): RGB {
  const max = Math.max(r, g, b);
  if (max <= 0) return [0, 0, 0];
  // Halfway between the peak and the luminance: pure blue is not as bright as white, but not dark either.
  const level = (0.5 * max + 0.5 * (0.3 * r + 0.55 * g + 0.15 * b)) / 255;
  const cool = clamp((b - r) / max, -1, 1);
  const end = cool > 0 ? COOL : WARM;
  const k = Math.abs(cool);
  return NEUTRAL.map((v, i) => Math.round((v + (end[i] - v) * k) * level)) as RGB;
}

/** Writes the image as RGB bytes to `frame`, dimmed, and with white-only panels converted. */
export function output(wall: Wall, brightness: number, frame: Uint8Array): void {
  const { data } = wall;
  for (const zone of wall.zones) {
    const o = zone.index * 3;
    const [r, g, b] = [data[o], data[o + 1], data[o + 2]];
    const c = SHAPES[zone.shape].whiteOnly ? toWhite(r, g, b) : [r, g, b];
    for (let i = 0; i < 3; i++) frame[o + i] = Math.round(c[i] * brightness);
  }
}

/** Index of the panel at a point in mm, or -1. */
export function panelAt(layout: Pick<Layout, 'panels'>, x: number, y: number): number {
  return layout.panels.findIndex((p) => contains(outlineOf(p), { x, y }));
}
