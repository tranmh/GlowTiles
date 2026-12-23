/** Patterns that move from panel to panel along the places where they are attached. */
import { clamp, mix, palette, scale } from '../color.js';
import { noise3, rand, randInt } from '../noise.js';
import { colorParam, definePattern, numberParam, paletteParam } from '../params.js';
import type { Wall } from '../wall.js';

/** The panels in groups that hang together, the largest first. */
function groupsOf(wall: Wall): number[][] {
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const { index } of wall.panels) {
    if (seen.has(index)) continue;
    const group = [index];
    seen.add(index);
    for (const at of group) {
      for (const next of wall.panels[at].neighbours) {
        if (seen.has(next)) continue;
        seen.add(next);
        group.push(next);
      }
    }
    groups.push(group);
  }
  return groups.sort((a, b) => b.length - a.length);
}

/** Next step on a shortest way from one panel to another that avoids `blocked`, or -1. */
function stepTowards(wall: Wall, from: number, to: number, blocked: ReadonlySet<number>): number {
  const first = new Map<number, number>([[from, -1]]);
  const queue = [from];
  for (const at of queue) {
    for (const next of wall.panels[at].neighbours) {
      if (first.has(next) || blocked.has(next)) continue;
      const step = at === from ? next : first.get(at)!;
      if (next === to) return step;
      first.set(next, step);
      queue.push(next);
    }
  }
  return -1;
}

export const snake = definePattern({
  id: 'snake',
  name: 'Snake',
  description: 'A snake hunts for food from panel to panel and grows until it is stuck',
  params: {
    color: colorParam('#30ff60'),
    palette: paletteParam('forest'),
    pace: numberParam(5, 1, 15, 0.5, 'Steps per second'),
    food: colorParam('#ff3040', 'Colour of the food'),
  },
  init: (wall) => {
    const home = groupsOf(wall)[0];
    return { home, body: [home[0]], target: -1, length: 3, step: 0, dying: 0 };
  },
  render(wall, t, dt, state, { color, palette: name, pace, food }) {
    const { home, body } = state;
    const start = () => {
      state.body = [home[randInt(home.length)]];
      state.length = 3;
      state.target = -1;
      state.dying = 0;
    };
    const place = () => {
      const free = home.filter((p) => !state.body.includes(p));
      state.target = free.length ? free[randInt(free.length)] : -1;
    };
    if (state.target < 0 && !state.dying) place();

    if (state.dying) {
      state.dying += dt;
      if (state.dying > 1.8) start();
    } else {
      for (state.step += dt * pace; state.step >= 1 && !state.dying; state.step--) {
        const head = body[0];
        const blocked = new Set(body);
        let next = state.target < 0 ? -1 : stepTowards(wall, head, state.target, blocked);
        if (next < 0) {
          // No way to the food: anywhere, as long as there is room.
          const open = wall.panels[head].neighbours.filter((p) => !blocked.has(p));
          next = open.length ? open[randInt(open.length)] : -1;
        }
        if (next < 0) {
          state.dying = 0.001;
          break;
        }
        body.unshift(next);
        if (next === state.target) {
          state.length += 2;
          place();
        }
        while (body.length > state.length) body.pop();
      }
    }

    wall.fade(Math.exp(-9 * dt));
    wall.paint((z) => {
      const c = wall.get(z.index);
      const ground = scale(palette(name, 0.05, color), 0.06 + 0.03 * noise3(z.x * 2, z.y * 2, t * 0.3));
      return [Math.max(c[0], ground[0]), Math.max(c[1], ground[1]), Math.max(c[2], ground[2])];
    });
    if (state.target >= 0) wall.setPanel(state.target, scale(food, 0.65 + 0.35 * Math.sin(t * 6)));
    const blink = state.dying ? 0.5 + 0.5 * Math.cos(state.dying * 14) : 1;
    state.body.forEach((panel, i) => {
      const k = i / Math.max(3, state.body.length);
      const skin = scale(palette(name, 0.35 + 0.35 * k, color), (1 - 0.5 * k) * blink);
      wall.setPanel(panel, i === 0 ? mix(skin, '#ffffff', 0.55 * blink) : skin);
    });
  },
});

export const spread = definePattern({
  id: 'spread',
  name: 'Spread',
  description: 'A colour infects neighbour after neighbour until the next one takes over',
  params: {
    color: colorParam('#ff5a3c'),
    palette: paletteParam('sunset'),
    pace: numberParam(1, 0.2, 4, 0.1, 'How fast it spreads'),
    pause: numberParam(1.2, 0, 10, 0.1, 'Seconds before the next colour starts'),
  },
  init: (wall) => ({
    groups: groupsOf(wall),
    /** Per panel: the time since it was infected with the current colour, or less than 0. */
    age: wall.panels.map(() => -1),
    /** Position in the palette of the current colour and of the one before. */
    now: rand(),
    before: -1,
    rest: 0,
    started: false,
  }),
  render(wall, t, dt, state, { color, palette: name, pace, pause }) {
    const seed = () => {
      state.age.fill(-1);
      for (const group of state.groups) state.age[group[randInt(group.length)]] = 0;
      state.rest = 0;
    };
    if (!state.started) {
      seed();
      state.started = true;
    }
    const caught: number[] = [];
    wall.panels.forEach(({ neighbours }, i) => {
      if (state.age[i] >= 0) {
        state.age[i] += dt;
        return;
      }
      const sick = neighbours.filter((n) => state.age[n] > 0.12 / pace).length;
      if (sick && rand() < 1 - Math.exp(-dt * pace * 3.2 * sick)) caught.push(i);
    });
    for (const i of caught) state.age[i] = 0;
    if (state.age.every((a) => a > 0.8)) {
      state.rest += dt;
      if (state.rest >= pause) {
        state.before = state.now;
        state.now = (state.now + rand(0.22, 0.5)) % 1;
        seed();
      }
    }
    const tint = (u: number, x: number, y: number) =>
      u < 0 ? scale(palette(name, 0.1, color), 0.06) : scale(palette(name, u + 0.05 * noise3(x * 1.8, y * 1.8, t * 0.2), color), 0.72 + 0.22 * noise3(x * 2.5, y * 2.5, t * 0.35));
    wall.paint((z) => {
      const age = state.age[z.panel];
      const old = tint(state.before, z.x, z.y);
      if (age < 0) return old;
      const flash = Math.exp(-age * 4) * clamp(age * 14);
      return mix(mix(old, tint(state.now, z.x, z.y), clamp(age * 5)), '#ffffff', 0.75 * flash);
    });
  },
});

export const thunderstorm = definePattern({
  id: 'thunderstorm',
  name: 'Thunderstorm',
  description: 'Lightning branches from panel to panel out of dark, drifting clouds',
  params: {
    color: colorParam('#8fb4ff', 'Colour of the lightning'),
    rate: numberParam(0.7, 0.1, 2, 0.05, 'Strikes per second'),
    clouds: numberParam(0.45, 0, 1, 0.05, 'Brightness of the clouds'),
  },
  init: () => ({ bolts: [] as { path: Map<number, number>; age: number; life: number }[], due: 0.75, sheet: 0, sheetX: 0 }),
  render(wall, t, dt, state, { color, rate, clouds }) {
    const { panels, halfWidth: w, halfHeight: h } = wall;
    state.due += dt * rate * (1 + 0.7 * noise3(t * 0.5, 2.5, 0.5));
    for (; state.due >= 1; state.due -= 1) {
      // Starts among the highest panels and works its way down; the number is the brightness of the panel.
      const high = [...panels].sort((a, b) => b.y - a.y).slice(0, Math.max(1, Math.ceil(panels.length / 5)));
      const path = new Map<number, number>();
      const strike = (from: number, strength: number, length: number) => {
        for (let at = from, n = 0; n < length; n++) {
          path.set(at, Math.max(strength, path.get(at) ?? 0));
          const next = panels[at].neighbours.filter((p) => !path.has(p) && panels[p].y < panels[at].y + 0.02);
          if (!next.length) break;
          if (strength > 0.6 && next.length > 1 && rand() < 0.4) strike(next[randInt(next.length)], strength * 0.5, 4);
          const open = next.filter((p) => !path.has(p));
          if (!open.length) break;
          at = open[randInt(open.length)];
        }
      };
      const start = high[randInt(high.length)];
      strike(start.index, 1, 40);
      state.bolts.push({ path, age: 0, life: rand(0.7, 1.2) });
      state.sheet = 1;
      state.sheetX = start.x;
    }
    state.sheet *= Math.exp(-dt * 3.5);
    wall.paint((z) => {
      const cloud = clamp(0.45 + 0.75 * noise3(z.x * 1.5 - t * 0.12, z.y * 2.3, t * 0.09));
      const base = mix('#05060f', '#3a4c86', cloud * (0.35 + 0.65 * clamp((z.y / h + 1) / 2)));
      const glow = state.sheet * cloud * Math.exp(-(((z.x - state.sheetX) / (0.7 * w)) ** 2));
      return mix(scale(base, 0.25 + 1.5 * clouds), color, 0.55 * glow);
    });
    for (const bolt of state.bolts) {
      bolt.age += dt;
      const p = bolt.age / bolt.life;
      // Two or three return strokes light up the same channel again.
      const k = (1 - p ** 2) * (0.6 + 0.4 * Math.abs(Math.cos(p * Math.PI * 2.5)));
      if (p >= 1) continue;
      for (const [panel, strength] of bolt.path) {
        for (const zone of panels[panel].zones) wall.max(zone, scale(mix(color, '#ffffff', 0.75 * strength * k), strength * k));
      }
    }
    state.bolts = state.bolts.filter((b) => b.age < b.life);
  },
});
