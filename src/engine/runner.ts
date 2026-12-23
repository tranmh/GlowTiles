import { clamp } from './color.js';
import { toRuntimeError, type FunctionCompiler } from './custom.js';
import { seedRandom } from './noise.js';
import type { Layout } from './layout.js';
import { resolveParams } from './params.js';
import { patternFromSource, sourceParams } from './sources.js';
import { DEFAULT_OPTIONS, LIMITS, type GlobalOptions, type Params, type Pattern, type Playback } from './types.js';
import { output, Wall } from './wall.js';

/** Longest pattern time per render call; longer steps are split so that simulations stay stable. */
const MAX_SUBSTEP = 1 / 20;
/** Longest real time per step(), so that a suspended browser tab does not cause a burst of work. */
const MAX_STEP = 0.25;

export interface RunnerInit {
  /** Explicitly set params; the rest come from the pattern's specs. */
  params?: Params;
  options?: Partial<GlobalOptions>;
  /** Seed for rand(). Default 1. */
  seed?: number;
}

/**
 * Runs one pattern. Note that rand() is a generator shared by the whole engine instance: interleaving
 * two runners is safe but makes their random sequences differ from a run on their own.
 */
export class PatternRunner {
  /** The surface the pattern draws on, before brightness is applied. */
  readonly wall: Wall;
  /** The output of the last step: RGB bytes per zone, brightness applied, white-only panels converted. The same buffer is reused: copy it to keep or transfer it. */
  readonly frame: Uint8Array;

  private readonly seed: number;
  private params: Params;
  private resolved: Params = {};
  private options: GlobalOptions;
  private state: unknown;
  private t = 0;
  private started = false;

  constructor(
    readonly pattern: Pattern,
    layout: Pick<Layout, 'panels'>,
    init: RunnerInit = {},
  ) {
    this.wall = new Wall(layout);
    this.frame = new Uint8Array(this.wall.size * 3);
    this.params = { ...init.params };
    this.options = { ...DEFAULT_OPTIONS };
    this.seed = init.seed ?? 1;
    this.setOptions(init.options ?? {});
  }

  /** Builds a runner from the server's state. Throws a PatternError if custom code does not compile. */
  static fromState(
    state: Pick<Playback, 'source' | 'layout' | 'options' | 'seed'>,
    compile?: FunctionCompiler,
  ): PatternRunner {
    return new PatternRunner(patternFromSource(state.source, compile), state.layout, {
      params: sourceParams(state.source),
      options: state.options,
      seed: state.seed,
    });
  }

  /** Pattern time in seconds. */
  get time(): number {
    return this.t;
  }

  /** Changes speed, brightness or base colour of the running animation. */
  setOptions(options: Partial<GlobalOptions>): void {
    const next = { ...this.options, ...options };
    next.speed = clamp(Number(next.speed) || 0, 0, LIMITS.maxSpeed);
    next.brightness = clamp(Number(next.brightness) || 0);
    this.options = next;
    this.resolved = resolveParams(this.pattern.params, this.params, next);
  }

  /** Replaces the explicit params of the running animation. */
  setParams(params: Params): void {
    this.params = { ...params };
    this.resolved = resolveParams(this.pattern.params, this.params, this.options);
  }

  /** Back to time 0 with a dark wall and the initial random seed. */
  reset(): void {
    this.t = 0;
    this.started = false;
    this.wall.clear();
    this.frame.fill(0);
  }

  /**
   * Advances by dt seconds of real time and returns `frame`: RGB bytes for each zone.
   * Throws a PatternError of kind 'runtime' if the pattern throws.
   */
  step(dt: number): Uint8Array {
    try {
      const first = !this.started;
      if (first) {
        seedRandom(this.seed);
        this.state = this.pattern.init?.(this.wall, this.resolved);
        this.started = true;
      }
      const total = clamp(Number(dt) || 0, 0, MAX_STEP) * this.options.speed;
      // When paused the image stays as it is, except that the very first frame is still drawn.
      const n = total > 0 ? Math.ceil(total / MAX_SUBSTEP - 1e-9) : first ? 1 : 0;
      for (let i = 0; i < n; i++) {
        const sub = total / n;
        this.t += sub;
        this.pattern.render(this.wall, this.t, sub, this.state, this.resolved);
      }
    } catch (e) {
      throw toRuntimeError(e, this.t);
    }
    output(this.wall, this.options.brightness, this.frame);
    return this.frame;
  }

  /**
   * Runs forward at `fps` steps per second until the pattern time reaches t. For snapshots and
   * validation. Does nothing while paused (speed 0) except drawing the first frame.
   */
  runTo(t: number, fps = 30): Uint8Array {
    const dt = 1 / fps;
    const { speed } = this.options;
    if (!this.started || speed === 0) this.step(0);
    while (speed > 0 && this.t < t - 1e-6) this.step(Math.min(dt, (t - this.t) / speed));
    return this.frame;
  }
}
