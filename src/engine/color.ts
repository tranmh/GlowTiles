/** An RGB triple, each channel 0-255. */
export type RGB = [number, number, number];

/** Anything the Wall API accepts as a colour: `[r,g,b]` (0-255), `#rrggbb`, `#rgb` or a colour name. */
export type ColorInput = readonly [number, number, number] | readonly number[] | string;

/** Used wherever a pattern has a single colour and no better idea. */
export const DEFAULT_COLOR = '#2f7bff';

export const COLOR_NAMES: Readonly<Record<string, string>> = {
  black: '#000000',
  off: '#000000',
  white: '#ffffff',
  gray: '#808080',
  grey: '#808080',
  red: '#ff0000',
  green: '#00ff00',
  blue: '#0000ff',
  yellow: '#ffff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  orange: '#ff8000',
  purple: '#8000ff',
  violet: '#a040ff',
  pink: '#ff4090',
  gold: '#ffb400',
  lime: '#80ff00',
  teal: '#00a0a0',
  turquoise: '#20e0c0',
  navy: '#000080',
  brown: '#8b4513',
};

const channel = (v: number): number => (v > 0 ? (v < 255 ? Math.round(v) : 255) : 0);

function parseString(input: string): RGB | null {
  const s = input.trim().toLowerCase();
  const hex = Object.hasOwn(COLOR_NAMES, s) ? COLOR_NAMES[s] : s;
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(hex);
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  const n = parseInt(h, 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

const cache = new Map<string, RGB>();

/** Like parseColor, but may return a shared array that must not be modified. */
export function resolveColor(input: ColorInput): Readonly<RGB> {
  if (typeof input === 'string') {
    let rgb = cache.get(input);
    if (!rgb) {
      const parsed = parseString(input);
      if (!parsed) {
        throw new Error(
          `Invalid colour "${input.slice(0, 40)}": use [r,g,b] (0-255), "#rrggbb" or one of ${Object.keys(COLOR_NAMES).join(', ')}`,
        );
      }
      if (cache.size > 2048) cache.clear();
      cache.set(input, (rgb = parsed));
    }
    return rgb;
  }
  // Duck-typed rather than Array.isArray-only so arrays from other realms (node:vm) work too.
  if (input && typeof input === 'object' && input.length === 3) {
    return [channel(input[0]), channel(input[1]), channel(input[2])];
  }
  throw new Error('Invalid colour: expected [r,g,b] (0-255), "#rrggbb" or a colour name');
}

/** Parses any accepted colour to a fresh `[r,g,b]` of integers 0-255. Throws on invalid input. */
export function parseColor(input: ColorInput): RGB {
  const c = resolveColor(input);
  return [c[0], c[1], c[2]];
}

export function isColor(input: unknown): input is ColorInput {
  try {
    resolveColor(input as ColorInput);
    return true;
  } catch {
    return false;
  }
}

export function toHex(color: ColorInput): string {
  return '#' + resolveColor(color).map((c) => c.toString(16).padStart(2, '0')).join('');
}

/** HSV to RGB. All inputs are 0-1; the hue wraps (0 = red, 1/3 = green, 2/3 = blue). */
export function hsv(h: number, s = 1, v = 1): RGB {
  const hue = (h - Math.floor(h)) * 6;
  const sat = clamp(s);
  const val = clamp(v) * 255;
  return [hsvChannel(5 + hue, sat, val), hsvChannel(3 + hue, sat, val), hsvChannel(1 + hue, sat, val)];
}

function hsvChannel(n: number, sat: number, val: number): number {
  const k = n % 6;
  return Math.round(val * (1 - sat * Math.max(0, Math.min(k, 4 - k, 1)))) || 0;
}

/** Linear blend: k = 0 gives a, k = 1 gives b. */
export function mix(a: ColorInput, b: ColorInput, k: number): RGB {
  const p = resolveColor(a);
  const q = resolveColor(b);
  const u = clamp(k);
  return [
    Math.round(p[0] + (q[0] - p[0]) * u),
    Math.round(p[1] + (q[1] - p[1]) * u),
    Math.round(p[2] + (q[2] - p[2]) * u),
  ];
}

/** Multiplies the brightness of a colour by k (result clamped to 0-255). */
export function scale(color: ColorInput, k: number): RGB {
  const c = resolveColor(color);
  return [channel(c[0] * k), channel(c[1] * k), channel(c[2] * k)];
}

export function clamp(v: number, lo = 0, hi = 1): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

const PALETTE_STOPS = {
  rainbow: ['#ff0000', '#ffaa00', '#80ff00', '#00ff55', '#00e0ff', '#0040ff', '#8000ff', '#ff00aa'],
  ocean: ['#001a80', '#0050ff', '#00c0ff', '#40ffe0', '#0090c0'],
  fire: ['#a00000', '#ff3000', '#ff9000', '#ffe040', '#ff5000'],
  sunset: ['#4000a0', '#c0008a', '#ff3050', '#ff9020', '#a01090'],
  neon: ['#ff00c8', '#8000ff', '#00d0ff', '#00ffa0'],
  forest: ['#006020', '#20c030', '#a0ff40', '#00a060'],
  ice: ['#1040ff', '#40a0ff', '#c0f0ff', '#60c0ff'],
  aurora: ['#00ff80', '#00d8a8', '#1890e0', '#7038ff', '#b030d0', '#10b070'],
  candy: ['#ff3b8d', '#ff8a5c', '#ffd166', '#5ce1c6', '#4d9dff', '#b06bff'],
} as const;
/** Parsed once: palettes are sampled for every zone in every frame. */
const PALETTES: Readonly<Record<string, readonly RGB[]>> = Object.fromEntries(
  Object.entries(PALETTE_STOPS).map(([name, stops]) => [name, stops.map((s) => parseColor(s))]),
);

/** Palette names; `base` means "shades of the pattern's colour". */
export const PALETTE_NAMES = ['base', 'rainbow', 'ocean', 'fire', 'sunset', 'neon', 'forest', 'ice', 'aurora', 'candy'] as const;
export type PaletteName = (typeof PALETTE_NAMES)[number];

/**
 * Samples a named palette at u. Palettes are cyclic: u wraps at 1.
 * `base` yields shades of `baseColor`; an unknown name is treated as `base`.
 */
export function palette(name: string, u: number, baseColor: ColorInput = DEFAULT_COLOR): RGB {
  const w = u - Math.floor(u);
  if (!Object.hasOwn(PALETTES, name)) {
    const tri = 1 - Math.abs(2 * w - 1);
    return tri < 0.6 ? scale(baseColor, 0.45 + (0.55 * tri) / 0.6) : mix(baseColor, 'white', (tri - 0.6) * 0.9);
  }
  const stops = PALETTES[name];
  const p = (w || 0) * stops.length;
  const i = Math.floor(p) % stops.length;
  return mix(stops[i], stops[(i + 1) % stops.length], p - Math.floor(p));
}

/** Black-body style ramp for heat 0-1: black, dark colour, full colour, near white. */
export function heat(name: string, h: number, baseColor: ColorInput = DEFAULT_COLOR): RGB {
  const k = clamp(h);
  if (name === 'fire') {
    if (k < 0.35) return mix('#000000', '#c01000', k / 0.35);
    if (k < 0.65) return mix('#c01000', '#ff7000', (k - 0.35) / 0.3);
    if (k < 0.88) return mix('#ff7000', '#ffd030', (k - 0.65) / 0.23);
    return mix('#ffd030', '#fff4c0', (k - 0.88) / 0.12);
  }
  const mid = name === 'base' ? resolveColor(baseColor) : palette(name, k * 0.8, baseColor);
  return k < 0.65 ? scale(mid, k / 0.65) : mix(mid, 'white', (k - 0.65) * 1.6);
}
