import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  attach,
  buildPreset,
  BUILTIN_PATTERNS,
  collides,
  compileCustomPattern,
  createFramePattern,
  createNoise3,
  DEFAULT_OPTIONS,
  freePorts,
  getLayoutPreset,
  hsv,
  isColor,
  LAYOUT_LIMITS,
  LAYOUT_PRESETS,
  LIMITS,
  mix,
  neighboursOf,
  overlaps,
  palette,
  parseColor,
  PATTERN_HELPERS,
  PatternError,
  PatternRunner,
  renderAscii,
  resolveParams,
  rotateGroup,
  SHAPE_IDS,
  SHAPES,
  snap,
  toHex,
  toWhite,
  validatePanels,
  validateParams,
  Wall,
  WALL_API_DOC,
  type FunctionCompiler,
  type Layout,
  type NowPlaying,
  type Panel,
  type ParamSpecs,
  type Pattern,
  type ShapeId,
} from '../src/engine/index.js';

const DT = 1 / 30;
const isLit = (frame: Uint8Array) => frame.some((v) => v > 0);
const lit = (wall: Wall) => wall.zones.filter((z) => wall.get(z.index).some((v) => v > 0)).length;

const panel = (id: string, shape: ShapeId, x = 0, y = 0, rotation = 0): Panel => ({ id, shape, x, y, rotation });
/** Ten squares side by side: zone i is panel i, from left to right. */
const ROW: Layout = { id: 'row', name: 'Row', panels: Array.from({ length: 10 }, (_, i) => panel(String(i), 'square', i * 150)) };
const SINGLE: Layout = { id: 'single', name: 'Single', panels: [panel('1', 'hexagon')] };
const LARGE: Layout = buildPreset(getLayoutPreset('mosaic')!, { columns: 20, rows: 10 });
const LAYOUTS = [...LAYOUT_PRESETS.map((p) => buildPreset(p)), SINGLE];

function run(pattern: Pattern, frames: number, dt = DT, init = {}, layout = ROW) {
  const runner = new PatternRunner(pattern, layout, init);
  let maxLit = 0;
  for (let i = 0; i < frames; i++) {
    runner.step(dt);
    maxLit = Math.max(maxLit, lit(runner.wall));
  }
  return { runner, maxLit };
}

function errorOf(fn: () => unknown): PatternError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PatternError);
    return e as PatternError;
  }
  throw new Error('expected a PatternError');
}


describe('layout geometry', () => {
  it('attaches every shape to every port of every shape without a gap or an overlap', () => {
    for (const a of SHAPE_IDS) {
      const target = panel('a', a, 12, -30, 17);
      SHAPES[a].ports.forEach((at, port) => {
        for (const b of SHAPE_IDS) {
          for (let ownPort = 0; ownPort < SHAPES[b].ports.length; ownPort++) {
            for (const turn of at.joint ? [0, 60, -60, 120, -120] : [0]) {
              const added = attach(target, { id: 'b', shape: b, port, ownPort, turn });
              const what = `${b}:${ownPort} at ${a}:${port} turned by ${turn}`;
              // Next to a joint, a wide panel at a sharp angle does hit the bar; the callers check for that.
              if (turn === 0 || b === 'line') expect(overlaps(target, added), what).toBe(false);
              expect(neighboursOf([target, added]), what).toEqual([[1], [0]]);
            }
          }
        }
      });
    }
  });

  it('attaches equal panels without turning them, and validates the port', () => {
    expect(attach(panel('a', 'hexagon'), { id: 'b', shape: 'hexagon', port: 1 }).rotation).toBe(0);
    expect(attach(panel('a', 'square', 0, 0, 30), { id: 'b', shape: 'square', port: 2 }).rotation).toBe(30);
    expect(attach(panel('a', 'line'), { id: 'b', shape: 'line', port: 0 })).toMatchObject({ x: 316, y: 0, rotation: 0 });
    expect(() => attach(panel('a', 'square'), { id: 'b', shape: 'square', port: 4 })).toThrow(/ports 0-3, not 4/);
    expect(() => attach(panel('a', 'square'), { id: 'b', shape: 'line', port: 1, ownPort: 2 })).toThrow(/ports 0-1, not 2/);
    expect(() => attach(panel('a', 'square'), { id: 'b', shape: 'line', port: 1, turn: 60 })).toThrow(/end of a line/);
    expect(() => attach(panel('a', 'line'), { id: 'b', shape: 'line', port: 1, turn: 45 })).toThrow(/turn must be/);
  });

  it('lets six bars meet at one joint', () => {
    const first = panel('0', 'line');
    const bars = [first, ...[0, 60, -60, 120, -120].map((turn, i) => attach(first, { id: String(i + 1), shape: 'line', port: 0, turn }))];
    expect(validatePanels(bars)).toEqual([]);
    expect(neighboursOf(bars).every((n) => n.length === 5)).toBe(true);
  });

  it('detects overlaps, not contact', () => {
    const a = panel('a', 'square');
    expect(overlaps(a, panel('b', 'square', 150))).toBe(false);
    expect(overlaps(a, panel('b', 'square', 146))).toBe(true);
    expect(overlaps(a, panel('b', 'square', 150, 0, 45))).toBe(true);
    // Bounding circles meet, the panels do not.
    expect(overlaps(a, panel('b', 'square', 152, 152))).toBe(false);
    expect(overlaps(a, panel('b', 'mini-triangle'))).toBe(true);
    expect(neighboursOf([a, panel('b', 'square', 150, 148)])).toEqual([[], []]);
    expect(neighboursOf([a, panel('b', 'square', 150, 75)])).toEqual([[1], [0]]);
  });

  it('finds the free ports', () => {
    const a = panel('a', 'hexagon');
    const b = attach(a, { id: 'b', shape: 'hexagon', port: 1 });
    const c = attach(a, { id: 'c', shape: 'line', port: 4 });
    expect(freePorts(a, [a, b, c])).toEqual([0, 2, 3, 5]);
    expect(freePorts(c, [a, b, c])).toHaveLength(1);
  });

  it('snaps to the nearest place that is free', () => {
    const wall = [panel('a', 'hexagon')];
    const right = attach(wall[0], { id: 'n', shape: 'hexagon', port: 0 });
    const near = (dx: number, dy: number, rotation = 0) => [panel('n', 'hexagon', right.x + dx, right.y + dy, rotation)];
    expect(snap(near(20, -15), wall, 60)).toEqual([right]);
    expect(snap(near(100, 0), wall, 60)).toBeNull();
    // The rotation is adapted, too; for a hexagon 57 degrees are nearly the same as none.
    expect(snap(near(5, 5, 57), wall, 60)![0].rotation).toBe(60);
    const taken = snap(near(20, -15), [...wall, { ...right, id: 'b' }], 400)!;
    expect(collides(taken, [...wall, { ...right, id: 'b' }])).toBe(false);
  });

  it('moves and turns groups as a whole', () => {
    const wall = [panel('a', 'square')];
    const pair = [panel('x', 'square', 170, 8), panel('y', 'triangle', 370, 8)];
    const snapped = snap(pair, wall, 60)!;
    expect(snapped[0]).toMatchObject({ x: 150, y: 0 });
    expect(snapped[1].x - snapped[0].x).toBeCloseTo(200);
    expect(snap([panel('x', 'square', 310, 8)], wall, 60)).toBeNull();
    const turned = rotateGroup(ROW.panels, 90);
    expect(validatePanels(turned)).toEqual([]);
    expect(turned[0].x).toBeCloseTo(turned[9].x);
    expect(rotateGroup([wall[0]], -30)[0]).toMatchObject({ x: 0, y: 0, rotation: 330 });
  });

  it('validates panels from outside', () => {
    expect(validatePanels([])).toHaveLength(1);
    expect(validatePanels(Array(201).fill(panel('a', 'line')))[0]).toMatch(/1 to 200/);
    expect(validatePanels([panel('a', 'square'), panel('a', 'square', 500)])[0]).toMatch(/Two panels/);
    expect(validatePanels([panel('<b>', 'square'), panel('b', 'constructor' as ShapeId, NaN)])).toHaveLength(3);
    expect(validatePanels(Array.from({ length: 9 }, (_, i) => panel(`p${i}`, 'square')))).toHaveLength(6);
  });
});

describe('layout presets', () => {
  it.each(LAYOUT_PRESETS.map((p) => [p.id, p] as const))('%s is valid at all sizes, connected and centred', (id, preset) => {
    const at = (pick: 'default' | 'min' | 'max') =>
      buildPreset(preset, Object.fromEntries(Object.entries(preset.params ?? {}).map(([k, s]) => [k, s.type === 'number' ? s[pick] : 0])));
    for (const pick of ['default', 'min', 'max'] as const) expect(validatePanels(at(pick).panels), `${id} ${pick}`).toEqual([]);
    const { panels } = at('default');
    const neighbours = neighboursOf(panels);
    const reached = new Set([0]);
    for (const i of reached) for (const n of neighbours[i]) reached.add(n);
    expect(reached.size).toBe(panels.length);
    const wall = new Wall({ panels });
    expect(Math.max(wall.halfWidth, wall.halfHeight)).toBeCloseTo(1);
  });

  it('includes every shape', () => {
    expect(new Set(LAYOUTS.flatMap((l) => l.panels.map((p) => p.shape)))).toEqual(new Set(SHAPE_IDS));
  });
});

describe('built-in patterns', () => {
  it('has exactly 20 unique ids', () => {
    expect(BUILTIN_PATTERNS).toHaveLength(20);
    expect(new Set(BUILTIN_PATTERNS.map((p) => p.id)).size).toBe(20);
    expect(new Set(BUILTIN_PATTERNS.map((p) => p.name)).size).toBe(20);
    for (const p of BUILTIN_PATTERNS) {
      expect(p.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(p.description).not.toBe('');
      expect(p.params).toHaveProperty('color');
    }
  });

  describe.each(BUILTIN_PATTERNS.map((p) => [p.id, p] as const))('%s', (_id, pattern) => {
    it('runs and lights something on every layout', () => {
      for (const layout of LAYOUTS) {
        const { runner, maxLit } = run(pattern, 240, DT, {}, layout);
        expect(maxLit, layout.id).toBeGreaterThan(0);
        expect(runner.wall.data.every(Number.isFinite), layout.id).toBe(true);
      }
    });

    it('has valid defaults and runs with every option and at the param limits', () => {
      const specs = pattern.params ?? {};
      expect(validateParams(specs, Object.fromEntries(Object.entries(specs).map(([k, s]) => [k, s.default])))).toEqual([]);
      for (const [key, spec] of Object.entries(specs)) {
        const values = spec.type === 'number' ? [spec.min, spec.max] : spec.type === 'select' ? spec.options : [];
        for (const value of values) {
          const { runner } = run(pattern, 60, DT, { params: { [key]: value } }, buildPreset(getLayoutPreset('mixed')!));
          expect(runner.wall.data.every(Number.isFinite), `${key}=${value}`).toBe(true);
        }
      }
    });

    it('copes with params changing while it runs, long steps and maximum speed', () => {
      const runner = new PatternRunner(pattern, ROW, { options: { speed: LIMITS.maxSpeed } });
      for (let i = 0; i < 40; i++) {
        runner.setOptions({ color: i % 2 ? 'red' : null });
        const numbers = Object.entries(pattern.params ?? {}).flatMap(([k, s]) => (s.type === 'number' ? [[k, i % 2 ? s.min : s.max]] : []));
        runner.setParams(Object.fromEntries(numbers));
        runner.step(0.25);
      }
    });

    it('is deterministic for a seed', () => {
      const frame = () => Array.from(run(pattern, 90, DT, { seed: 7 }).runner.frame);
      expect(frame()).toEqual(frame());
    });

    it('renders a frame for 200 panels in under 2 ms', () => {
      const runner = new PatternRunner(pattern, LARGE);
      runner.runTo(1);
      // The best of several rounds, because other tests run at the same time.
      const rounds = Array.from({ length: 5 }, () => {
        const start = performance.now();
        for (let i = 0; i < 20; i++) runner.step(DT);
        return (performance.now() - start) / 20;
      });
      expect(Math.min(...rounds)).toBeLessThan(2);
    });
  });
});

describe('Wall', () => {
  it('normalises the coordinates', () => {
    const wall = new Wall(ROW);
    expect(wall.size).toBe(10);
    expect([wall.halfWidth, wall.halfHeight, wall.unit]).toEqual([1, expect.closeTo(0.1), expect.closeTo(0.2)]);
    expect(wall.zones[0]).toMatchObject({ x: expect.closeTo(-0.9), y: expect.closeTo(0), r: expect.closeTo(0.9), panel: 0 });
    expect(wall.panels[4].neighbours).toEqual([3, 5]);
    expect(wall.nearest(0.68, 3).index).toBe(8);
    expect(new Wall(SINGLE).unit).toBe(1);
  });

  it('sets, adds, blends and ignores zones that do not exist', () => {
    const wall = new Wall(ROW);
    wall.set(1, 'red').add(1, [100, 20, 0]).max(1, [0, 10, 5]);
    expect(wall.get(1)).toEqual([255, 20, 5]);
    wall.set(-1, 'red').set(10, 'red').set(1.5, 'red').set(NaN, 'red').setPanel(99, 'red').add(10, 'red').max(10, 'red');
    expect(lit(wall)).toBe(1);
    expect(wall.get(99)).toEqual([0, 0, 0]);
    expect(wall.set(2, [300, -5, NaN]).get(2)).toEqual([255, 0, 0]);
    expect(() => wall.set(0, 'reddish')).toThrow(/Invalid colour/);
  });

  it('paints, leaving out what the function does not return', () => {
    const wall = new Wall(ROW).fill('blue').paint((z, i) => (z.x > 0 && i !== 9 ? 'red' : null));
    expect(wall.zones.map((z) => wall.get(z.index)[0] > 0)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 0].map(Boolean));
  });

  it('draws soft dots, lines and rings', () => {
    const brightness = (wall: Wall) => wall.zones.map((z) => wall.get(z.index)[0]);
    expect(brightness(new Wall(ROW).dot(-0.9, 0, 0, 'red'))).toEqual([255, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(brightness(new Wall(ROW).dot(-0.8, 0, 0, 'red')).slice(0, 3)).toEqual([128, 128, 0]);
    expect(brightness(new Wall(ROW).line(-0.9, 0, 0.1, 0, 'red', 0))).toEqual([255, 255, 255, 255, 255, 255, 0, 0, 0, 0]);
    expect(brightness(new Wall(ROW).ring(0, 0, 0.5, 'red', 0))).toEqual([0, 0, 255, 0, 0, 0, 0, 255, 0, 0]);
  });

  it('fades to black', () => {
    const wall = new Wall(ROW).fill('white');
    for (let i = 0; i < 200; i++) wall.fade(0.95);
    expect(lit(wall)).toBe(0);
    expect(lit(wall.fill('white').fade(NaN))).toBe(0);
  });

  it('turns every colour into white on panels that show nothing else', () => {
    const layout = { panels: [panel('e', 'elements-hexagon'), panel('h', 'hexagon', 300)] };
    const runner = new PatternRunner(compileCustomPattern('wall.fill(params.c)', { params: { c: { type: 'color', default: 'red', description: '' } } }), layout);
    for (const c of ['red', 'lime', 'blue', '#ff00ff']) {
      runner.setParams({ c });
      const [r, g, b] = runner.step(DT);
      // Between candle light and daylight, never a saturated colour.
      expect(Math.min(r, g, b) / Math.max(r, g, b), c).toBeGreaterThan(0.25);
      expect(Array.from(runner.frame.slice(18))).toEqual(parseColor(c));
    }
    const [warm, cool] = [toWhite(255, 0, 0), toWhite(0, 0, 255)];
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(cool[2]).toBeGreaterThan(cool[0]);
    expect(toWhite(0, 0, 0)).toEqual([0, 0, 0]);
  });
});

describe('snapshot text', () => {
  const shot = (layout: Layout, colors: Record<number, string>) => {
    const wall = new Wall(layout);
    for (const [i, c] of Object.entries(colors)) wall.set(Number(i), c);
    return renderAscii(Uint8Array.from(wall.data), layout);
  };

  it('draws the wall the right way up and lists the colours', () => {
    const layout = { id: '', name: '', panels: [panel('up', 'square', 0, 150), panel('down', 'square'), panel('side', 'square', 300)] };
    const text = shot(layout, { 0: 'red', 1: '#000050' });
    expect(text).toContain('Lit: 2 of 3 zones on 3 panels');
    const map = text.split('\n').slice(3, -3);
    expect(map[0]).toMatch(/^R+$/);
    expect(map.at(-1)).toMatch(/^b+ +\.+$/);
    expect(text).toContain('up: #ff0000, down: #000050, side: #000000');
  });

  it('shows light bars and keeps large walls short', () => {
    expect(shot({ id: '', name: '', panels: [panel('a', 'line', 0, 0, 60)] }, { 0: 'red', 1: 'blue' })).toMatch(/B[^]*R/);
    const text = shot(LARGE, {});
    expect(text).not.toContain('Colours by panel');
    expect(text.length).toBeLessThan(4000);
  });
});

describe('colours and noise', () => {
  it('parses all accepted formats', () => {
    expect(parseColor('#ff8000')).toEqual([255, 128, 0]);
    expect(parseColor('#F80')).toEqual([255, 136, 0]);
    expect(parseColor(' Red ')).toEqual([255, 0, 0]);
    expect(parseColor([300, -5, 12.6])).toEqual([255, 0, 13]);
    expect(toHex([1, 2, 255])).toBe('#0102ff');
    for (const bad of ['', 'nocolour', '#12345', 'constructor', [1, 2], null, 5]) expect(isColor(bad)).toBe(false);
    expect(() => parseColor('nocolour')).toThrow(/Invalid colour/);
  });

  it('converts and mixes', () => {
    expect(hsv(0)).toEqual([255, 0, 0]);
    expect(hsv(1 / 3)).toEqual([0, 255, 0]);
    expect(hsv(-1 / 3)).toEqual([0, 0, 255]);
    expect(mix('black', 'white', 0.5)).toEqual([128, 128, 128]);
    expect(palette('rainbow', 1.25)).toEqual(palette('rainbow', 0.25));
  });

  it('has bounded, seeded noise', () => {
    const [a, b, c] = [createNoise3(1), createNoise3(1), createNoise3(2)];
    let differs = false;
    for (let i = 0; i < 500; i++) {
      const p = [i * 0.37, i * -0.21, i * 0.11] as const;
      expect(Math.abs(a(...p))).toBeLessThanOrEqual(1.1);
      expect(a(...p)).toBe(b(...p));
      differs ||= a(...p) !== c(...p);
    }
    expect(differs).toBe(true);
  });
});

describe('params', () => {
  const specs: ParamSpecs = {
    color: { type: 'color', default: '#0000ff', description: '' },
    palette: { type: 'select', default: 'rainbow', options: ['base', 'rainbow'], description: '' },
    n: { type: 'number', default: 3, min: 1, max: 5, step: 1, description: '' },
  };

  it('reports problems', () => {
    expect(validateParams(specs, { n: 2, color: 'red' })).toEqual([]);
    expect(validateParams(specs, { n: 9, color: 'x', palette: 'y', foo: 1 })).toHaveLength(4);
  });

  it('applies defaults, clamping and the base colour precedence', () => {
    expect(resolveParams(specs)).toEqual({ color: '#0000ff', palette: 'rainbow', n: 3 });
    expect(resolveParams(specs, { n: 99 }).n).toBe(5);
    expect(resolveParams(specs, { n: 2.4 }).n).toBe(2);
    expect(resolveParams(specs, {}, { color: 'red' })).toMatchObject({ color: 'red', palette: 'base' });
    expect(resolveParams(specs, { color: 'lime' }, { color: 'red' })).toMatchObject({ color: 'lime', palette: 'base' });
    expect(resolveParams(specs, { palette: 'rainbow' }, { color: 'red' }).palette).toBe('rainbow');
  });
});

describe('PatternRunner', () => {
  const clock: Pattern = {
    id: 'clock', name: '', description: '',
    render: (wall, t) => void wall.clear().set(Math.floor(t + 1e-6), [200, 100, 0]),
  };

  it('applies speed, brightness and pause', () => {
    const { runner } = run(clock, 30, DT, { options: { speed: 2, brightness: 0.5 } });
    expect(runner.time).toBeCloseTo(2);
    expect(Array.from(runner.frame.slice(6, 9))).toEqual([100, 50, 0]);
    expect(runner.wall.get(2)).toEqual([200, 100, 0]);
    runner.setOptions({ speed: 0, brightness: 0 });
    // The shuffle options are for the server.
    runner.setOptions({ shuffle: false, shuffleSeconds: 60 });
    expect(isLit(runner.step(DT))).toBe(false);
    expect(runner.time).toBeCloseTo(2);
  });

  it('draws the first frame even when paused, runs to a time, resets', () => {
    const runner = new PatternRunner(clock, ROW, { options: { speed: 0 } });
    expect(isLit(runner.step(DT))).toBe(true);
    runner.setOptions({ speed: 3 });
    runner.runTo(4);
    expect(runner.time).toBeCloseTo(4);
    expect(runner.wall.get(4)[0]).toBe(200);
    runner.reset();
    expect(runner.time).toBe(0);
    expect(isLit(runner.frame)).toBe(false);
  });

  it('is built from a JSON round trip of every kind of source', () => {
    const base = { revision: 1, seed: 3, startedAt: 0, layout: ROW, options: { ...DEFAULT_OPTIONS } };
    const sources: NowPlaying['source'][] = [
      { kind: 'builtin', patternId: 'heartbeat', params: { bpm: 90 } },
      { kind: 'custom', pattern: { id: 'c', name: 'C', description: '', code: 'wall.fill("red")' }, params: {} },
      { kind: 'frames', frames: [[{ panel: '1', color: 'red' }]], fps: 5, loop: true },
      { kind: 'panels', panels: [{ panel: '1', zone: 0, color: [1, 2, 3] }, { panel: 'gone', color: 'red' }] },
    ];
    for (const source of sources) {
      const state = JSON.parse(JSON.stringify({ ...base, source })) as NowPlaying;
      const runner = PatternRunner.fromState(state);
      expect(isLit(runner.runTo(0.2))).toBe(true);
    }
    expect(() => PatternRunner.fromState({ ...base, source: { kind: 'builtin', patternId: 'x', params: {} } })).toThrow(/Unknown/);
  });
});

describe('custom patterns', () => {
  it('compiles code with helpers, state and params', () => {
    const pattern = compileCustomPattern(
      `wall.clear();
       state.n = (state.n ?? 0) + 1;
       const clamp = (v) => v; // helpers may be shadowed
       wall.set(clamp(state.n), hsv(noise3(t, 0, 0)));
       wall.set(params.level, mix('red', 'blue', rand())); // trailing comment`,
      { params: { level: { type: 'number', default: 4, min: 0, max: 9, description: '' } } },
    );
    const { runner } = run(pattern, 3);
    expect(lit(runner.wall)).toBe(2);
    expect(runner.wall.get(3)).not.toEqual([0, 0, 0]);
    expect(runner.wall.get(4)).not.toEqual([0, 0, 0]);
  });

  it('reports syntax errors at compile time', () => {
    for (const code of ['wall.set(1, 2', '} function x() {', 'const = 5']) {
      const error = errorOf(() => compileCustomPattern(code));
      expect(error.kind).toBe('syntax');
      expect(error.message).toMatch(/SyntaxError/);
    }
  });

  it('reports runtime errors with their position', () => {
    const runner = new PatternRunner(compileCustomPattern('wall.clear();\nif (t > 0.5)\n  missing();'), ROW);
    runner.step(DT);
    const error = errorOf(() => runner.runTo(1));
    expect(error.toInfo()).toMatchObject({ kind: 'runtime', line: 3, message: 'ReferenceError: missing is not defined' });
    expect(error.time).toBeGreaterThan(0.5);
    expect(errorOf(() => run(compileCustomPattern('wall.fill("bluish")'), 1)).message).toMatch(/Invalid colour/);
    expect(errorOf(() => run(compileCustomPattern('throw null'), 1)).message).toBe('null');
  });

  it('runs inside node:vm, where a timeout stops endless loops', () => {
    const context = vm.createContext({});
    const F = vm.runInContext('Function', context) as FunctionConstructor;
    const compile: FunctionCompiler = (args, body) => new F(...args, body) as never;
    const start = (code: string) => {
      const runner = new PatternRunner(compileCustomPattern(code, { compile }), ROW);
      context.tick = () => runner.runTo(0.1);
      vm.runInContext('tick()', context, { timeout: 200 });
      return runner;
    };
    expect(start('wall.set(1, [1, 0, 0])').wall.get(1)[0]).toBe(1);
    expect(errorOf(() => start('\nnull.x')).line).toBe(2);
    expect(errorOf(() => compileCustomPattern('(', { compile })).kind).toBe('syntax');
    expect(() => start('for (;;) {}')).toThrow(/timed out/);
  });

  it('documents every Wall method and helper', () => {
    const methods = Object.getOwnPropertyNames(Wall.prototype).filter((m) => !['constructor', 'offset', 'raise', 'brush', 'size'].includes(m));
    for (const m of methods) expect(WALL_API_DOC).toContain(`wall.${m}(`);
    for (const h of Object.keys(PATTERN_HELPERS)) expect(WALL_API_DOC).toContain(h);
    // The examples in the document are indented blocks after EXAMPLES.
    const examples = WALL_API_DOC.split('EXAMPLES\n')[1].split(/^\S.*:$/m).filter((s) => s.trim());
    expect(examples).toHaveLength(2);
    for (const code of examples) expect(run(compileCustomPattern(code), 60).maxLit).toBeGreaterThan(0);
  });
});

describe('frame player', () => {
  const frames = [0, 1, 2].map((x) => [{ panel: String(x), color: '#ffffff' }]);
  const positions = (loop: boolean) => {
    const runner = new PatternRunner(createFramePattern({ frames, fps: 10, loop }), ROW);
    runner.step(0);
    return Array.from({ length: 5 }, () => {
      const x = [0, 1, 2].find((i) => runner.wall.get(i)[0] > 0);
      expect(lit(runner.wall)).toBe(1);
      runner.step(0.1);
      return x;
    });
  };

  it('loops or holds the last frame', () => {
    expect(positions(true)).toEqual([0, 1, 2, 0, 1]);
    expect(positions(false)).toEqual([0, 1, 2, 2, 2]);
  });

  it('accepts an empty sequence', () => {
    expect(isLit(run(createFramePattern({ frames: [] }), 3).runner.frame)).toBe(false);
  });
});

describe('contract', () => {
  it('has limits and defaults that fit together', () => {
    const zones = Math.max(...SHAPE_IDS.map((id) => SHAPES[id].zones.length));
    expect(LIMITS.maxColorsPerFrame).toBe(LAYOUT_LIMITS.maxPanels * zones);
    expect(LIMITS.maxTotalColors).toBeGreaterThanOrEqual(LIMITS.maxColorsPerFrame);
    expect(DEFAULT_OPTIONS).toEqual({ speed: 1, brightness: 1, color: null, shuffle: true, shuffleSeconds: 30, shuffleWhat: 'patterns', shuffleFrom: 'presets' });
    expect(DEFAULT_OPTIONS.shuffleSeconds).toBeGreaterThanOrEqual(LIMITS.minShuffleSeconds);
    expect(DEFAULT_OPTIONS.shuffleSeconds).toBeLessThanOrEqual(LIMITS.maxShuffleSeconds);
  });
});
