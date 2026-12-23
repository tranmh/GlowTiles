import { clamp, hsv, lerp, mix, palette, scale } from './color.js';
import { noise3, rand, randInt } from './noise.js';
import type { CustomPatternDef, Pattern, PatternErrorInfo } from './types.js';

/** A pattern that does not compile or that threw while rendering. */
export class PatternError extends Error implements PatternErrorInfo {
  override readonly name = 'PatternError';

  constructor(
    readonly kind: PatternErrorInfo['kind'],
    message: string,
    readonly line?: number,
    readonly column?: number,
    readonly time?: number,
  ) {
    super(message);
  }

  /** Plain object for JSON messages. */
  toInfo(): PatternErrorInfo {
    return { kind: this.kind, message: this.message, line: this.line, column: this.column, time: this.time };
  }
}

/** Functions and constants that custom pattern code can use without importing anything. */
export const PATTERN_HELPERS = {
  hsv,
  mix,
  scale,
  palette,
  noise3,
  rand,
  randInt,
  clamp,
  lerp,
  TAU: Math.PI * 2,
} as const;

/**
 * Same contract as `new Function(...argNames, body)`. A node:vm host passes the Function constructor
 * of its context: `const F = vm.runInContext('Function', ctx); compile: (args, body) => new F(...args, body)`.
 */
export type FunctionCompiler = (argNames: string[], body: string) => (...args: any[]) => any;

const defaultCompiler: FunctionCompiler = (argNames, body) => new Function(...argNames, body) as (...a: any[]) => any;

export interface CompileOptions extends Partial<Omit<CustomPatternDef, 'code'>> {
  compile?: FunctionCompiler;
}

const RENDER_ARGS = ['wall', 't', 'dt', 'state', 'params'];
const SOURCE_NAME = 'glowtiles-pattern.js';
/** `new Function` puts two lines before the body. */
const HEADER_LINES = 2;

const messageOf = (e: unknown): string => {
  const { name, message } = (e ?? {}) as { name?: unknown; message?: unknown };
  // Duck-typed because errors thrown inside a node:vm context are not instances of our Error.
  if (typeof message !== 'string') return String(e);
  return name && name !== 'Error' ? `${String(name)}: ${message}` : message;
};

/** Wraps anything thrown by a pattern's init/render, with the position in custom code when known. */
export function toRuntimeError(e: unknown, time: number): PatternError {
  if (e instanceof PatternError) return e;
  const stack = String((e as { stack?: unknown } | null)?.stack ?? '');
  const m = new RegExp(`${SOURCE_NAME.replace('.', '\\.')}:(\\d+)(?::(\\d+))?`).exec(stack);
  return new PatternError(
    'runtime',
    messageOf(e),
    m ? Number(m[1]) - HEADER_LINES : undefined,
    m?.[2] ? Number(m[2]) : undefined,
    time,
  );
}

/**
 * Compiles the body of `render(wall, t, dt, state, params)` to a Pattern. Throws a PatternError of
 * kind 'syntax' if the code does not parse. Nothing of the code is executed until the first render.
 * `state` starts as an empty object and persists between frames.
 */
export function compileCustomPattern(code: string, options: CompileOptions = {}): Pattern<Record<string, unknown>> {
  const { compile = defaultCompiler, id = 'custom', name = 'Custom pattern', description = '', params } = options;
  let render: (...args: any[]) => void;
  try {
    // On its own first, so that an unbalanced brace cannot close the wrapper below.
    compile(RENDER_ARGS, `"use strict"; ${code}\n`);
    // The helpers live in an outer scope so that code may declare its own `const clamp = ...`.
    const factory = compile(
      Object.keys(PATTERN_HELPERS),
      `"use strict"; return function render(${RENDER_ARGS.join(', ')}) { ${code}\n};\n//# sourceURL=${SOURCE_NAME}`,
    );
    render = factory(...Object.values(PATTERN_HELPERS));
  } catch (e) {
    throw new PatternError('syntax', messageOf(e));
  }
  return { id, name, description, params, init: () => ({}), render };
}
