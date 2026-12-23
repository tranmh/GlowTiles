/** Patterns made of things that move about or appear at random. */
import { clamp, heat, mix, palette, scale } from '../color.js';
import { noise3, rand, randInt } from '../noise.js';
import { colorParam, definePattern, numberParam, paletteParam } from '../params.js';

const TAU = Math.PI * 2;

export const ripple = definePattern({
  id: 'ripple',
  name: 'Ripple',
  description: 'Rings spread from random panels like drops on a pond',
  params: {
    color: colorParam('#20a0ff'),
    palette: paletteParam('ice'),
    drops: numberParam(1.1, 0.1, 3, 0.1, 'Drops per second'),
    pace: numberParam(0.6, 0.2, 2, 0.05, 'Speed of the rings'),
  },
  init: () => ({ drops: [] as { x: number; y: number; age: number; hue: number }[], due: 1 }),
  render(wall, t, dt, state, { color, palette: name, drops, pace }) {
    for (state.due += dt * drops; state.due >= 1; state.due--) {
      const { x, y } = wall.zones[randInt(wall.size)];
      state.drops.push({ x, y, age: 0, hue: rand() });
    }
    const width = Math.max(wall.unit * 0.75, 0.09);
    wall.paint((z) => scale(palette(name, 0.05, color), 0.07 + 0.05 * noise3(z.x * 2, z.y * 2, t * 0.4)));
    for (const d of state.drops) {
      d.age += dt;
      const radius = d.age * pace;
      const strength = 1.15 * Math.exp(-d.age * 0.6);
      for (const z of wall.zones) {
        const away = Math.hypot(z.x - d.x, z.y - d.y) - radius;
        // A bright front with a weaker second ring behind it.
        const k = Math.exp(-((away / width) ** 2)) + 0.4 * Math.exp(-(((away + 3 * width) / width) ** 2));
        const flash = d.age < 0.5 ? Math.exp(-(((away + radius) / width) ** 2)) * (1 - d.age * 2) : 0;
        if (k + flash > 0.02) wall.add(z.index, mix(palette(name, d.hue, color), '#ffffff', 0.2 * strength + 0.5 * flash), k * strength + flash);
      }
    }
    state.drops = state.drops.filter((d) => d.age < 6);
  },
});

export const rain = definePattern({
  id: 'rain',
  name: 'Rain',
  description: 'Drops run down the wall and splash at the lower edge',
  params: {
    color: colorParam('#3c9cff'),
    palette: paletteParam('base'),
    density: numberParam(1, 0.2, 3, 0.1, 'Amount of rain'),
    pace: numberParam(1.1, 0.3, 3, 0.1, 'Speed of the drops'),
  },
  init: () => ({ drops: [] as { x: number; y: number; floor: number; v: number; hue: number }[], splashes: [] as { x: number; y: number; hue: number }[], due: 1 }),
  render(wall, t, dt, state, { color, palette: name, density, pace }) {
    const { unit, halfWidth: w, halfHeight: h } = wall;
    wall.fade(Math.exp(-2.6 * dt));
    for (state.due += (dt * density * 1.4 * w) / Math.max(unit, 0.1); state.due >= 1; state.due--) {
      const { x } = wall.zones[randInt(wall.size)];
      // The lower edge at this place: walls need not be rectangular.
      const floor = Math.min(...wall.zones.filter((z) => Math.abs(z.x - x) < unit * 0.6).map((z) => z.y));
      state.drops.push({ x, y: h + unit * rand(0.5, 2), floor, v: pace * rand(0.75, 1.3), hue: rand() });
    }
    // The brighter part of the "base" palette is nearly white, which is kept for the heads of the drops.
    const tint = (hue: number) => palette(name, name === 'base' ? 0.12 + hue * 0.18 : hue, color);
    for (const d of state.drops) {
      d.y -= d.v * dt;
      for (const z of wall.zones) {
        const k = 1 - Math.hypot((z.x - d.x) / 0.7, z.y - d.y) / (unit * 0.95);
        if (k > 0) wall.max(z.index, mix(scale(tint(d.hue), Math.min(1, k * 1.6)), '#ffffff', 0.6 * k ** 3));
      }
      if (d.y <= d.floor) state.splashes.push({ x: d.x, y: d.floor, hue: d.hue });
    }
    state.drops = state.drops.filter((d) => d.y > d.floor);
    for (const s of state.splashes) wall.dot(s.x, s.y, unit * 0.45, mix(tint(s.hue), '#ffffff', 0.35));
    state.splashes = [];
    // A trace of wet reflections instead of plain black.
    wall.paint((z) => {
      const c = wall.get(z.index);
      const base = scale(tint(0.2), 0.08 + 0.03 * noise3(z.x * 3, z.y * 3 + t * 0.8, 0.5));
      return [Math.max(c[0], base[0]), Math.max(c[1], base[1]), Math.max(c[2], base[2])];
    });
  },
});

export const fire = definePattern({
  id: 'fire',
  name: 'Fire',
  description: 'Flames lick upwards from the lower edge, with embers above the tips',
  params: {
    color: colorParam('#ff5000', 'Flame colour of the "base" palette'),
    palette: paletteParam('fire'),
    height: numberParam(0.75, 0.3, 1.5, 0.05, 'Height of the flames as a share of the wall'),
    embers: numberParam(3, 0, 12, 0.5, 'Embers per second'),
  },
  init: () => ({ embers: [] as { x: number; y: number; v: number; seed: number; age: number; life: number }[], due: 0 }),
  render(wall, t, dt, state, { color, palette: name, height, embers }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    const flicker = 1 + 0.14 * noise3(t * 2.1, 5.5, 0.5);
    wall.paint((z) => {
      const rise = (z.y / h + 1) / 2 / (height * flicker);
      // Two octaves that move upwards, stretched into tongues.
      const tongues = noise3(z.x * 2.6, z.y * 1.3 - t * 1.5, t * 0.35) + 0.55 * noise3(z.x * 5.5 + 40, z.y * 2.6 - t * 2.6, t * 0.6);
      return heat(name, 1.02 - 0.92 * rise + tongues * (0.2 + 0.28 * Math.min(1, rise)), color);
    });
    for (state.due += dt * embers; state.due >= 1; state.due--) {
      state.embers.push({ x: rand(-w, w) * 0.8, y: -h + rand(0.3, 0.8) * 2 * h * height, v: rand(0.35, 0.8), seed: rand(100), age: 0, life: rand(1, 2.4) });
    }
    for (const e of state.embers) {
      e.age += dt;
      e.y += e.v * dt;
      e.x += noise3(e.seed, t * 0.9, 0.5) * 0.7 * dt;
      wall.dot(e.x, e.y, unit * 0.1, heat(name, 0.85 * (1 - e.age / e.life), color));
    }
    state.embers = state.embers.filter((e) => e.age < e.life);
  },
});

interface Rocket {
  x: number;
  y: number;
  v: number;
  top: number;
  hue: number;
}
interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  hue: number;
}

export const fireworks = definePattern({
  id: 'fireworks',
  name: 'Fireworks',
  description: 'Rockets climb and burst into sparks that sink and fade',
  params: {
    color: colorParam('#ffb020'),
    palette: paletteParam('rainbow'),
    rate: numberParam(1.2, 0.2, 3, 0.1, 'Rockets per second'),
    size: numberParam(1, 0.5, 2, 0.1, 'Size of the bursts'),
  },
  init: () => ({ rockets: [] as Rocket[], sparks: [] as Spark[], due: 1 }),
  render(wall, _t, dt, state, { color, palette: name, rate, size }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    wall.fade(Math.exp(-3.2 * dt));
    for (state.due += dt * rate; state.due >= 1; state.due--) {
      state.rockets.push({ x: rand(-0.85, 0.85) * w, y: -h, v: h * rand(1.3, 1.8), top: rand(-0.05, 0.75) * h, hue: rand() });
    }
    for (const r of state.rockets) {
      r.y += r.v * dt;
      wall.dot(r.x, r.y, unit * 0.12, '#ffd9a0');
      if (r.y < r.top) continue;
      wall.dot(r.x, r.y, unit * 0.4, '#ffffff');
      const n = 16;
      const speed = Math.max(0.75, unit * 3.2) * size * rand(0.8, 1.15);
      const second = rand() < 0.4 ? r.hue + 0.33 : r.hue;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU + rand(0.2);
        // Every other spark is slower and forms an inner ring.
        const v = speed * (i % 2 ? 1 : 0.5);
        state.sparks.push({ x: r.x, y: r.y, vx: v * Math.cos(a), vy: v * Math.sin(a), age: 0, life: rand(1.1, 1.8), hue: i % 2 ? r.hue : second });
      }
    }
    state.rockets = state.rockets.filter((r) => r.y < r.top);
    const drag = Math.exp(-1.7 * dt);
    for (const s of state.sparks) {
      s.age += dt;
      s.vx *= drag;
      s.vy = s.vy * drag - 0.28 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const k = 1 - s.age / s.life;
      if (k > 0) wall.dot(s.x, s.y, 0, scale(mix(palette(name, s.hue, color), '#ffffff', clamp(k - 0.85) * 3), Math.min(1, k * 1.9)));
    }
    state.sparks = state.sparks.filter((s) => s.age < s.life);
  },
});

export const twinkle = definePattern({
  id: 'twinkle',
  name: 'Twinkle',
  description: 'Stars flare up at random places and fade into the night',
  params: {
    color: colorParam('#ffb45a'),
    palette: paletteParam('base'),
    density: numberParam(0.3, 0.05, 1, 0.05, 'Share of the wall that is alight'),
    background: numberParam(0.12, 0, 0.5, 0.01, 'Brightness of the night sky'),
  },
  init: (wall) => ({ stars: wall.zones.map(() => ({ age: 0, life: 0, hue: 0, peak: 0 })) }),
  render(wall, t, dt, { stars }, { color, palette: name, density, background }) {
    const mean = 2.2;
    wall.paint((z, i) => {
      const s = stars[i];
      s.age += dt;
      if (s.age >= s.life && rand() < (dt / mean) * (density / Math.max(0.02, 1 - density))) {
        Object.assign(s, { age: 0, life: rand(0.8, 2 * mean - 0.8), hue: rand(), peak: rand() < 0.2 ? 1 : rand(0.45, 0.8) });
      }
      const p = s.life ? s.age / s.life : 1;
      // Up quickly, down slowly.
      const k = p >= 1 ? 0 : (p < 0.18 ? p / 0.18 : ((1 - p) / 0.82) ** 1.7) * s.peak;
      const sky = scale('#2848c8', background * (0.7 + 0.6 * noise3(z.x * 1.5, z.y * 1.5, t * 0.12)));
      return mix(sky, mix(palette(name, 0.2 + 0.7 * s.hue, color), '#ffffff', clamp(k - 0.7) * 2), k);
    });
  },
});

export const fireflies = definePattern({
  id: 'fireflies',
  name: 'Fireflies',
  description: 'Warm points wander about and gradually blink in step',
  params: {
    color: colorParam('#d8ff40'),
    palette: paletteParam('base'),
    count: numberParam(14, 3, 40, 1, 'Number of fireflies'),
    harmony: numberParam(0.5, 0, 2, 0.1, 'How strongly they adapt to each other'),
  },
  init: () => ({ flies: [] as { x: number; y: number; seed: number; phase: number; pace: number }[] }),
  render(wall, t, dt, state, { color, palette: name, count, harmony }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    while (state.flies.length < count) state.flies.push({ x: rand(-w, w), y: rand(-h, h), seed: rand(1000), phase: rand(), pace: rand(0.36, 0.44) });
    state.flies.length = count;
    // Each one is drawn towards the average rhythm; after a while they fall apart and start again.
    let [c, s] = [0, 0];
    for (const f of state.flies) {
      c += Math.cos(f.phase * TAU) / count;
      s += Math.sin(f.phase * TAU) / count;
    }
    const together = Math.sin(t * 0.13 - 0.4) > -0.55 ? harmony * 0.35 : -0.25;
    wall.fade(Math.exp(-3 * dt));
    wall.paint((z) => {
      const dusk = scale('#0a5a3c', 0.24 + 0.16 * noise3(z.x * 1.6, z.y * 1.6, t * 0.1));
      const now = wall.get(z.index);
      return [Math.max(now[0], dusk[0]), Math.max(now[1], dusk[1]), Math.max(now[2], dusk[2])];
    });
    state.flies.forEach((f, i) => {
      const a = f.phase * TAU;
      f.phase = (f.phase + dt * (f.pace + together * (s * Math.cos(a) - c * Math.sin(a)) * 0.5) + 1) % 1;
      f.x = clamp(f.x + noise3(f.seed, t * 0.25, 0.5) * 0.45 * dt, -w, w);
      f.y = clamp(f.y + noise3(f.seed + 300, t * 0.25, 0.5) * 0.45 * dt, -h, h);
      const k = f.phase < 0.12 ? f.phase / 0.12 : Math.exp(-(f.phase - 0.12) * 4.5);
      wall.dot(f.x, f.y, unit * 0.3, scale(mix(name === 'base' ? color : palette(name, i / count, color), '#fff6c0', 0.35 * k), k));
    });
  },
});

export const comet = definePattern({
  id: 'comet',
  name: 'Comet',
  description: 'Bright heads with long tails circle the wall',
  params: {
    color: colorParam('#40b0ff'),
    palette: paletteParam('neon'),
    count: numberParam(3, 1, 8, 1, 'Number of comets'),
    tail: numberParam(1.2, 0.3, 4, 0.1, 'Length of the tails in seconds'),
  },
  render(wall, t, dt, _state, { color, palette: name, count, tail }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    wall.fade(Math.exp((-2.6 / tail) * dt));
    // In small steps, so that a fast head leaves no gaps.
    const steps = 3;
    for (let i = 0; i < count; i++) {
      for (let n = steps - 1; n >= 0; n--) {
        const s = (t - (n / steps) * dt) * 0.95 + (i / count) * TAU;
        const orbit = 0.72 + 0.2 * Math.sin(s * 0.31 + i * 1.9);
        const x = w * orbit * Math.cos(s);
        const y = h * orbit * Math.sin(s * (count > 1 && i % 2 ? 2 : 1) + 0.5 * Math.sin(t * 0.11));
        const c = palette(name, i / count + t * 0.02, color);
        wall.dot(x, y, unit * 0.2, c);
        if (n === 0) wall.dot(x, y, -unit * 0.4, '#ffffff');
      }
    }
  },
});

export const equalizer = definePattern({
  id: 'equalizer',
  name: 'Equalizer',
  description: 'Spectrum bars with falling peaks dance to an imaginary beat',
  params: {
    color: colorParam('#00e0a0'),
    palette: paletteParam('neon'),
    bpm: numberParam(112, 60, 180, 1, 'Beats per minute'),
  },
  init: (wall) => {
    const bars = Math.max(1, Math.min(24, Math.round((2 * wall.halfWidth) / wall.unit)));
    return { levels: Array<number>(bars).fill(0), peaks: Array<number>(bars).fill(0), beats: 0 };
  },
  render(wall, t, dt, state, { color, palette: name, bpm }) {
    const { halfWidth: w, halfHeight: h, unit } = wall;
    const { levels, peaks } = state;
    state.beats += (dt * bpm) / 60;
    const beat = state.beats - Math.floor(state.beats);
    const half = (state.beats * 2) % 1;
    levels.forEach((level, i) => {
      const u = levels.length > 1 ? i / (levels.length - 1) : 0;
      // Bass kicks on the beat, treble ticks twice as often, voices in between wander.
      const kick = Math.exp(-beat * 4) * (1 - u) ** 1.5;
      const hat = Math.exp(-half * 6) * u ** 1.5 * 0.75;
      const voice = 0.4 + 0.75 * noise3(i * 1.37, t * 1.8, 0.5);
      const target = clamp(0.7 * kick + hat + voice * (0.4 + 0.45 * Math.sin(u * Math.PI)));
      levels[i] = level + (target - level) * (1 - Math.exp(-dt * (target > level ? 28 : 6)));
      peaks[i] = Math.max(levels[i], peaks[i] - 0.45 * dt);
    });
    const edge = Math.min(0.5, unit / (2 * h));
    wall.paint((z) => {
      const i = clamp(Math.floor(((z.x / w + 1) / 2) * levels.length), 0, levels.length - 1);
      const y = clamp((z.y / h + 1) / 2 - edge / 2);
      const lit = clamp((levels[i] - y) / edge + 0.5);
      const cap = clamp(1 - Math.abs(peaks[i] - y) / edge) * 0.8;
      const c = palette(name, 0.08 + y * 0.62, color);
      return mix(scale(c, Math.max(0.06 + 0.94 * lit, cap)), '#ffffff', cap * 0.4);
    });
  },
});
