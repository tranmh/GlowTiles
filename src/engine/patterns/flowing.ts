/** Patterns that are a pure function of place and time: gradients, clouds and waves. */
import { clamp, lerp, mix, palette, scale } from '../color.js';
import { noise3 } from '../noise.js';
import { colorParam, definePattern, numberParam, paletteParam } from '../params.js';

const TAU = Math.PI * 2;
const smooth = (v: number) => {
  const k = clamp(v);
  return k * k * (3 - 2 * k);
};

export const colorFlow = definePattern({
  id: 'color-flow',
  name: 'Colour flow',
  description: 'A gradient drifts across the wall and slowly turns its direction',
  params: {
    color: colorParam(),
    palette: paletteParam('candy'),
    width: numberParam(3, 1, 8, 0.1, 'Width of the gradient; the wall is 2 wide'),
    turn: numberParam(1, 0, 5, 0.1, 'How fast the direction turns'),
  },
  render(wall, t, _dt, _state, { color, palette: name, width, turn }) {
    const a = 0.5 + t * 0.09 * turn;
    const [ca, sa] = [Math.cos(a), Math.sin(a)];
    wall.paint((z) => {
      const along = z.x * ca + z.y * sa;
      const across = z.y * ca - z.x * sa;
      const bend = 0.16 * Math.sin(across * 2.2 + t * 0.4);
      // A soft shimmer keeps large walls from looking flat.
      const shimmer = 0.8 + 0.2 * Math.sin(along * 5 - t * 1.3 + across * 2);
      return scale(palette(name, (along + bend) / width - t * 0.06, color), shimmer);
    });
  },
});

export const aurora = definePattern({
  id: 'aurora',
  name: 'Aurora',
  description: 'Curtains of green and violet light sway over a dark sky',
  params: {
    color: colorParam('#20ff9a', 'Main colour of the "base" palette'),
    palette: paletteParam('aurora'),
    calm: numberParam(1, 0.3, 3, 0.1, 'Higher values move more slowly'),
  },
  render(wall, t, _dt, _state, { color, palette: name, calm }) {
    const s = t / calm;
    wall.paint((z) => {
      const h = z.y / wall.halfHeight;
      // The folds of the curtains lean and wander; they are much higher than wide.
      const x = z.x + 0.22 * Math.sin(z.y * 1.8 + s * 0.35) + 0.12 * Math.sin(s * 0.23);
      const fold = 0.5 + 0.85 * noise3(x * 2.1, z.y * 0.35 + 7, s * 0.16);
      const ray = 0.75 + 0.35 * noise3(x * 6, 3.5, s * 0.5);
      const lower = smooth((h + 1.15 + 0.35 * noise3(x * 1.7, 20.5, s * 0.12)) * 1.4);
      const k = smooth(fold) * ray * lower * (1 - 0.3 * clamp(h));
      const c = palette(name, 0.02 + 0.3 * (h + 1) * 0.8 + 0.12 * noise3(x * 1.2, 1.5, s * 0.1), color);
      return mix('#020a1e', c, clamp(k * 1.15));
    });
  },
});

export const plasma = definePattern({
  id: 'plasma',
  name: 'Plasma',
  description: 'Soft clouds of flowing colour with glowing seams',
  params: {
    color: colorParam(),
    palette: paletteParam('neon'),
    zoom: numberParam(1, 0.4, 2.5, 0.1, 'Size of the clouds'),
    contrast: numberParam(1.6, 0, 4, 0.1, 'How dark the gaps between the clouds are'),
  },
  render(wall, t, _dt, _state, { color, palette: name, zoom, contrast }) {
    const f = 2.6 / zoom;
    const [ox, oy] = [0.7 * Math.sin(t * 0.31), 0.7 * Math.cos(t * 0.23)];
    wall.paint((z) => {
      const v =
        Math.sin(z.x * f + t * 0.7) +
        Math.sin((z.y * 1.1 - z.x * 0.4) * f - t * 0.55) +
        Math.sin((z.x + z.y) * f * 0.7 + t * 0.4) +
        Math.sin(Math.hypot(z.x - ox, z.y - oy) * f * 1.5 - t * 0.9);
      const glow = (0.5 + 0.5 * Math.sin(v * 1.9 + t * 0.35)) ** contrast;
      return scale(palette(name, v * 0.16 + t * 0.03, color), 0.06 + 0.94 * glow);
    });
  },
});

export const oceanWaves = definePattern({
  id: 'ocean-waves',
  name: 'Ocean waves',
  description: 'Swells roll through the deep blue with foam on their crests',
  params: {
    color: colorParam('#0a6cff', 'Water colour of the "base" palette'),
    palette: paletteParam('ocean'),
    swell: numberParam(1, 0.4, 2.5, 0.1, 'Distance between the waves'),
    foam: numberParam(0.7, 0, 1, 0.05, 'Amount of foam'),
  },
  render(wall, t, _dt, _state, { color, palette: name, swell, foam }) {
    const f = 4.4 / swell;
    wall.paint((z) => {
      const x = z.x * 0.94 + z.y * 0.42 + 0.25 * noise3(z.x * 1.2, z.y * 1.2, t * 0.12);
      const wave = 0.5 + 0.5 * Math.sin(x * f - t * 1.25);
      const cross = 0.5 + 0.5 * Math.sin((z.y * 0.9 - z.x * 0.35) * f * 0.6 + t * 0.6);
      // Sharpened crests and wide troughs, as real waves have.
      const h = 0.75 * wave ** 2.2 + 0.25 * cross;
      const water = scale(palette(name, 0.04 + 0.4 * h, color), 0.12 + 0.88 * h);
      const crest = smooth((h - 0.74) * 5) * (0.55 + 0.6 * noise3(z.x * 4, z.y * 4, t * 0.7));
      return mix(water, '#e8fbff', clamp(crest) * foam);
    });
  },
});

export const lavaLamp = definePattern({
  id: 'lava-lamp',
  name: 'Lava lamp',
  description: 'Large warm blobs rise, merge and sink again',
  params: {
    color: colorParam('#ff3c1e', 'Wax colour of the "base" palette'),
    palette: paletteParam('sunset'),
    blobs: numberParam(6, 2, 12, 1, 'Number of blobs'),
    size: numberParam(1, 0.5, 2, 0.1, 'Size of the blobs'),
  },
  render(wall, t, _dt, _state, { color, palette: name, blobs, size }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    const radius = Math.max(0.27 * size, unit * 1.1);
    const list = Array.from({ length: blobs }, (_, i) => {
      const p = i * 2.399;
      return {
        x: w * 0.85 * Math.sin(p * 1.7 + t * 0.07 * (1 + (i % 3) * 0.3)),
        y: h * 1.05 * Math.sin(p + t * (0.16 + 0.035 * (i % 4))),
        r: radius * (0.75 + 0.45 * Math.abs(Math.sin(p * 3.1))),
      };
    });
    wall.paint((z) => {
      let field = 0;
      for (const b of list) field += (b.r * b.r) / ((z.x - b.x) ** 2 + (z.y - b.y) ** 2 + 0.01);
      const wax = smooth((field - 1) * 1.5);
      const u = 0.42 + 0.22 * (z.y / h) * -1 + 0.05 * Math.sin(t * 0.13);
      const liquid = scale(palette(name, 0.04, color), 0.13 + 0.05 * (1 - z.y / h));
      const hot = mix(palette(name, u, color), '#ffe9b0', clamp((field - 2.8) * 0.2, 0, 0.5));
      return mix(liquid, hot, wax);
    });
  },
});

export const breathing = definePattern({
  id: 'breathing',
  name: 'Breathing',
  description: 'The whole wall swells and fades calmly, starting from its middle',
  params: {
    color: colorParam('#ff8a3c'),
    palette: paletteParam('base'),
    seconds: numberParam(7, 2, 20, 0.5, 'Length of a breath in seconds'),
  },
  render(wall, t, _dt, _state, { color, palette: name, seconds }) {
    wall.paint((z) => {
      const phase = t / seconds - z.r * 0.13;
      const cycle = phase - Math.floor(phase);
      // In faster than out, with a rest at the end.
      const k = cycle < 0.4 ? smooth(cycle / 0.4) : cycle < 0.9 ? 1 - smooth((cycle - 0.4) / 0.5) : 0;
      const c = name === 'base' ? mix(color, '#ffffff', 0.3 * k * (1 - clamp(z.r))) : palette(name, Math.floor(phase) * 0.17 + z.r * 0.18, color);
      return scale(c, 0.05 + 0.95 * k * (1 - 0.25 * z.r));
    });
  },
});

export const heartbeat = definePattern({
  id: 'heartbeat',
  name: 'Heartbeat',
  description: 'A lub-dub pulse runs from the middle outwards',
  params: {
    color: colorParam('#ff1230'),
    palette: paletteParam('base'),
    bpm: numberParam(58, 30, 160, 1, 'Beats per minute'),
  },
  init: () => ({ beats: 0 }),
  render(wall, _t, dt, state, { color, palette: name, bpm }) {
    state.beats += (dt * bpm) / 60;
    const bump = (p: number, at: number, width: number) => (p < at ? Math.exp(-(((p - at) / 0.035) ** 2)) : Math.exp(-(p - at) / width));
    wall.paint((z) => {
      const phase = state.beats - z.r * 0.3;
      const p = phase - Math.floor(phase);
      const k = clamp(bump(p, 0.1, 0.09) + 0.7 * bump(p, 0.36, 0.13)) * (1 - 0.35 * z.r);
      const c = name === 'base' ? color : palette(name, z.r * 0.4 + state.beats * 0.03, color);
      return mix(scale(c, 0.05 + 0.95 * k), '#ffffff', 0.45 * clamp((k - 0.75) * 4));
    });
  },
});

export const kaleidoscope = definePattern({
  id: 'kaleidoscope',
  name: 'Kaleidoscope',
  description: 'Mirrored segments of colour turn, open and close',
  params: {
    color: colorParam('#ff4fa0'),
    palette: paletteParam('rainbow'),
    segments: numberParam(6, 2, 12, 1, 'Number of mirrored segments'),
    spin: numberParam(1, -4, 4, 0.1, 'Speed and direction of the rotation'),
  },
  render(wall, t, _dt, _state, { color, palette: name, segments, spin }) {
    const slice = TAU / segments;
    wall.paint((z) => {
      const turned = z.angle + t * 0.12 * spin;
      const folded = Math.abs(turned - slice * Math.round(turned / slice));
      const [x, y] = [z.r * Math.cos(folded), z.r * Math.sin(folded)];
      const shape = noise3(x * 2.4 - t * 0.16, y * 3.4 + 4, t * 0.17) + 0.45 * Math.sin(x * 7 - y * 5 - t * 0.8);
      const glow = smooth(0.62 + 0.75 * shape);
      return scale(palette(name, x * 0.55 + 0.35 * shape - t * 0.05, color), 0.07 + 0.93 * glow);
    });
  },
});

/** Key colours of the sky over one day: low and high in the sky. */
const SKY: readonly (readonly [at: number, low: string, high: string])[] = [
  [0, '#030720', '#01020c'],
  [0.14, '#1a1650', '#050724'],
  [0.22, '#e0501e', '#3a1f70'],
  [0.29, '#ffb050', '#4a78d8'],
  [0.42, '#6cc4ff', '#1668e8'],
  [0.6, '#78c8ff', '#1866e0'],
  [0.72, '#ffa040', '#4a58c0'],
  [0.79, '#ff3a18', '#6a1c78'],
  [0.87, '#38124e', '#0a0a30'],
  [1, '#030720', '#01020c'],
];

export const sunrise = definePattern({
  id: 'sunrise',
  name: 'Sunrise',
  description: 'Night, dawn, day and dusk pass over the wall',
  params: {
    color: colorParam('#ffd060', 'Colour of the sun'),
    seconds: numberParam(40, 10, 300, 5, 'Length of a day in seconds'),
    stars: numberParam(0.35, 0, 1, 0.05, 'Share of panels with a star at night'),
  },
  render(wall, t, _dt, _state, { color, seconds, stars }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    // Starts shortly before dawn, so that something happens at once.
    const day = (t / seconds + 0.17) % 1;
    const i = Math.max(1, SKY.findIndex(([at]) => at >= day));
    const [a, b] = [SKY[i - 1], SKY[i]];
    const k = (day - a[0]) / (b[0] - a[0]);
    const [low, high] = [mix(a[1], b[1], k), mix(a[2], b[2], k)];
    const night = clamp(1 - (0.5 - Math.abs(day - 0.5) - 0.12) * 12);
    // The sun is up from 0.2 to 0.82 and moves along an arc from left to right.
    const arc = (day - 0.2) / 0.62;
    const [sx, sy] = [lerp(-0.85, 0.85, arc) * w, h * (-1.15 + 1.75 * Math.sin(clamp(arc) * Math.PI))];
    const up = smooth(arc * 12) * smooth((1 - arc) * 12);
    const size = Math.max(0.13, unit * 0.65);
    wall.paint((z) => {
      const height = clamp((z.y / h + 1) / 2);
      let c = mix(low, high, height ** 0.8);
      const d = Math.hypot(z.x - sx, z.y - sy);
      c = mix(c, color, up * 0.75 * Math.exp(-((d / (size * 3)) ** 2)));
      c = mix(c, '#fffbe8', up * clamp(1.5 - d / size));
      if (night > 0) {
        const seed = Math.sin(z.index * 127.1 + 11.7) * 43758.5;
        const s = seed - Math.floor(seed);
        if (s < stars) c = mix(c, '#cfdcff', night * height * (0.35 + 0.4 * Math.sin(t * (1 + s * 6) + s * 90)));
      }
      return c;
    });
  },
});
