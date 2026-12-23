import vm from 'node:vm';
import {
  createFramePattern,
  createStaticPattern,
  DEFAULT_OPTIONS,
  litCount,
  PatternError,
  PatternRunner,
  renderAscii,
  type CustomPatternDef,
  type FunctionCompiler,
  type Layout,
  type Panel,
  type PatternErrorInfo,
  type Playback,
} from '../engine/index.js';

/** How many seconds of a new pattern are tried out before it is accepted. */
const VALIDATION_SECONDS = 3;
/** Snapshots simulate from time 0, so later times are capped. */
export const MAX_SNAPSHOT_TIME = 60;

interface Budget {
  fps: number;
  /**
   * Computing time in ms after which a simulation stops between two frames. The server answers nothing
   * else meanwhile (viewers go on: they animate by themselves).
   */
  softMs: number;
  /** Computing time after which it is aborted, which only happens if a single frame does not finish. */
  hardMs: number;
}
/** Allows about 22 ms per frame: this machine may be slower than the viewer's, but 30 fps must be within reach. */
const VALIDATION: Budget = { fps: 30, softMs: 2000, hardMs: 3000 };
/** The lowest rate at which patterns still advance in the steps they are made for (1/20 s) gets furthest. */
const SNAPSHOT: Budget = { fps: 20, softMs: 1500, hardMs: 2500 };
/** Average time per frame above which a new pattern is accepted with a warning. */
const SLOW_FRAME_MS = 10;

export interface Snapshot {
  /** Pattern time that was actually reached. */
  time: number;
  litCount: number;
  /** Why an earlier time than the wanted one was reached, if so. */
  stoppedBy?: 'cap' | 'budget';
  /** Rendered at full brightness, so that dimmed patterns stay readable. */
  ascii: string;
}

interface Simulation extends Snapshot {
  frames: number;
  elapsedMs: number;
  everLit: boolean;
}

type Playable = Pick<Playback, 'source' | 'layout' | 'seed' | 'options'>;

/** What to tell the user at startup if this Node.js cannot run patterns at full speed, or null. */
export function slowSandboxWarning(): string | null {
  if (vm.constants.DONT_CONTEXTIFY !== undefined) return null;
  return (
    `WARNING: Node.js ${process.versions.node} runs patterns many times slower on the server than newer versions do, so ` +
    'create_pattern will reject ordinary patterns as too slow. Use Node.js 22.8 or newer.'
  );
}

/**
 * Runs a pattern from its start up to pattern time t (or until the soft limit) and returns the last
 * frame. Custom code is compiled and called inside a node:vm context with a timeout. That contains
 * mistakes such as endless loops; it is NOT a security boundary against hostile code.
 */
function simulate(state: Playable, t: number, { fps, softMs, hardMs }: Budget): Simulation {
  // afterEvaluate: promise callbacks also run under the timeout instead of blocking the server later.
  // DONT_CONTEXTIFY: otherwise each use of a global such as Math is many times slower than in the
  // viewer, which adds up in long loops. Before Node 22.8 it is undefined, i.e. a normal context:
  // see slowSandboxWarning.
  const ctx = vm.createContext(vm.constants.DONT_CONTEXTIFY ?? {}, { microtaskMode: 'afterEvaluate' });
  const F = vm.runInContext('Function', ctx) as FunctionConstructor;
  const compile: FunctionCompiler = (args, body) => new F(...args, body) as ReturnType<FunctionCompiler>;
  const runner = PatternRunner.fromState(
    { ...state, options: { ...state.options, speed: 1, brightness: 1 } },
    compile,
  );
  const start = performance.now();
  let frames = 0;
  let everLit = false;
  ctx.tick = () => {
    do {
      runner.runTo(Math.min(t, frames / fps), fps);
      frames++;
      everLit ||= runner.frame.some((v) => v > 0);
    } while (runner.time < t - 1e-6 && performance.now() - start < softMs);
  };
  try {
    vm.runInContext('tick()', ctx, { timeout: hardMs });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw e;
    throw new PatternError(
      'runtime',
      `Timeout: the frame at t=${runner.time.toFixed(2)}s did not finish. Look for an endless loop, or do much less work per frame.`,
    );
  }
  const elapsedMs = performance.now() - start;
  const snapshot = toSnapshot(runner.frame, runner.time, state.layout);
  if (runner.time < t - 1e-6) snapshot.stoppedBy = 'budget';
  return { ...snapshot, frames, elapsedMs, everLit };
}

function toSnapshot(frame: Uint8Array, time: number, layout: Layout): Snapshot {
  return { time, litCount: litCount(frame), ascii: renderAscii(frame, layout) };
}

/** What the wall shows at pattern time t, or as late as possible. Throws a PatternError if the pattern fails. */
export function takeSnapshot(state: Playable, t: number): Snapshot {
  const { source, layout } = state;
  if (source.kind === 'panels' || source.kind === 'frames') {
    // These depend on t alone, so there is nothing to simulate and no need for a cap.
    const pattern = source.kind === 'panels' ? createStaticPattern(source.panels) : createFramePattern(source);
    const runner = new PatternRunner({ ...pattern, render: (wall, _t, dt) => pattern.render(wall, t, dt, undefined, {}) }, layout);
    return toSnapshot(runner.step(0), t, layout);
  }
  const { time, litCount, ascii, stoppedBy } = simulate(state, Math.min(t, MAX_SNAPSHOT_TIME), SNAPSHOT);
  return { time, litCount, ascii, stoppedBy: stoppedBy ?? (t > MAX_SNAPSHOT_TIME ? 'cap' : undefined) };
}

export type ValidationResult =
  | { ok: true; warnings: string[]; snapshot: Snapshot }
  | { ok: false; error: string };

const panel = (id: string, shape: Panel['shape'], x: number, y: number): Panel => ({ id, shape, x, y, rotation: 0 });
/** Every kind of panel, apart from each other: finds code that relies on neighbours or a certain layout. */
const TEST_LAYOUT: Layout = {
  id: 'test',
  name: 'Test',
  panels: [panel('1', 'elements-hexagon', 0, 0), panel('2', 'line', 0, 300), panel('3', 'triangle', 400, 100)],
};

/**
 * Compiles custom code and tries out its first seconds on the given layout and on a small one with other
 * panels. Never throws because of the code.
 */
export function validatePattern(pattern: CustomPatternDef, layout: Layout): ValidationResult {
  const result = tryOut(pattern, layout);
  if (!result.ok) return result;
  const other = tryOut(pattern, TEST_LAYOUT);
  if (other.ok) return result;
  return {
    ok: false,
    error: `It works on the current layout but not on a test layout with 3 separate panels, and the user can change the layout at any time.\n${other.error}`,
  };
}

function tryOut(pattern: CustomPatternDef, layout: Layout): ValidationResult {
  const state: Playable = { source: { kind: 'custom', pattern, params: {} }, layout, seed: 1, options: { ...DEFAULT_OPTIONS } };
  try {
    const { frames, elapsedMs, everLit, ...snapshot } = simulate(state, VALIDATION_SECONDS, VALIDATION);
    const frameMs = Math.round(elapsedMs / frames);
    const hint = 'Loop over all zones only a few times per frame and avoid loops inside loops.';
    if (snapshot.stoppedBy) {
      return { ok: false, error: `Too slow: a frame takes about ${frameMs} ms to compute, aim for less than ${SLOW_FRAME_MS} ms. ${hint}` };
    }
    const warnings: string[] = [];
    if (!everLit) warnings.push(`No zone was lit during the first ${VALIDATION_SECONDS} seconds.`);
    if (frameMs > SLOW_FRAME_MS) {
      warnings.push(`A frame takes about ${frameMs} ms to compute and may stutter, aim for less than ${SLOW_FRAME_MS} ms. ${hint}`);
    }
    return { ok: true, warnings, snapshot };
  } catch (e) {
    return { ok: false, error: describeError(e, pattern.code) };
  }
}

/** Error text for an LLM: kind, message, position and the offending line where known. */
export function describeError(e: unknown, code?: string): string {
  const info = e as Partial<PatternErrorInfo>;
  const message = String(info?.message ?? e).slice(0, 1000);
  if (info?.kind === 'syntax') {
    const plain = message.replace(/^SyntaxError: /, '');
    return `Syntax error: ${code === undefined ? plain : explainSyntaxError(code, plain)}`;
  }
  const { line, time } = info ?? {};
  const at = [line !== undefined && `line ${line}`, time !== undefined && `t=${time.toFixed(2)}s`].filter(Boolean);
  const text = line === undefined ? undefined : code?.split('\n')[line - 1]?.trim();
  return `Runtime error${at.length ? ` at ${at.join(', ')}` : ''}: ${message}${text ? `\n  > ${text.slice(0, 200)}` : ''}`;
}

/**
 * Adds the position to a syntax error. Errors from the Function constructor carry none; vm.Script puts
 * it at the top of the stack.
 */
function explainSyntaxError(code: string, message: string): string {
  const header = 'function render(wall, t, dt, state, params) { "use strict"; ';
  const lines = code.split('\n');
  try {
    new vm.Script(`(${header}${code}\n})`, { filename: 'pattern' });
  } catch (e) {
    const match = /^pattern:(\d+)\n/.exec(String((e as Error).stack));
    const line = match ? Number(match[1]) : 0;
    if (line > lines.length) {
      // The parser stumbled over the wrapper, so its message is about a token that is not in the user's code.
      return hasSurplusBrace(header, code)
        ? 'The code has a closing brace "}" without a matching opening one.'
        : `The code ends unexpectedly after line ${lines.length}: a bracket, brace, string or template is not closed, or the last statement is incomplete.`;
    }
    if (line > 0) return `${message}\nAt line ${line}:\n  > ${lines[line - 1].trim().slice(0, 200)}`;
  }
  return message;
}

/** Whether the code itself closes the function that is wrapped around it. */
function hasSurplusBrace(header: string, code: string): boolean {
  try {
    new vm.Script(`${header}${code}`);
    return true;
  } catch {
    return false;
  }
}
