import { clamp, isColor, DEFAULT_COLOR, PALETTE_NAMES } from './color.js';
import type {
  ColorParamSpec,
  GlobalOptions,
  NumberParamSpec,
  Params,
  ParamSpec,
  ParamSpecs,
  ParamValue,
  Pattern,
  SelectParamSpec,
} from './types.js';
import type { Wall } from './wall.js';

export const colorParam = (def = DEFAULT_COLOR, description = 'Main colour'): ColorParamSpec => ({
  type: 'color',
  default: def,
  description,
});

export const paletteParam = (def: (typeof PALETTE_NAMES)[number] = 'base'): SelectParamSpec => ({
  type: 'select',
  default: def,
  options: PALETTE_NAMES,
  description: 'Colour scheme; "base" uses shades of the main colour',
});

export const numberParam = (
  def: number,
  min: number,
  max: number,
  step: number,
  description: string,
): NumberParamSpec => ({ type: 'number', default: def, min, max, step, description });

type ValuesOf<P extends ParamSpecs> = {
  [K in keyof P]: P[K] extends { type: 'number' } ? number : P[K] extends { type: 'boolean' } ? boolean : string;
};

/** Declares a pattern with `params` and `state` typed from its specs and its init(). */
export function definePattern<const P extends ParamSpecs, S = undefined>(pattern: {
  id: string;
  name: string;
  description: string;
  params: P;
  init?(wall: Wall, params: ValuesOf<P>): S;
  render(wall: Wall, t: number, dt: number, state: S, params: ValuesOf<P>): void;
}): Pattern<S> {
  return pattern;
}

/** Explains why a value does not fit its spec, or returns null if it does. */
function checkParam(spec: ParamSpec, value: unknown): string | null {
  switch (spec.type) {
    case 'number':
      return typeof value === 'number' && value >= spec.min && value <= spec.max
        ? null
        : `must be a number from ${spec.min} to ${spec.max}`;
    case 'color':
      return typeof value === 'string' && isColor(value) ? null : 'must be a colour such as "#ff8800" or "red"';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false';
    case 'select':
      return spec.options.includes(value as string) ? null : `must be one of: ${spec.options.join(', ')}`;
    case 'text':
      return typeof value === 'string' && value.length <= spec.maxLength
        ? null
        : `must be a string of at most ${spec.maxLength} characters`;
  }
}

/** Strict check for user input. Returns readable problems; an empty array means valid. */
export function validateParams(specs: ParamSpecs | undefined, params: Record<string, unknown>): string[] {
  const known = specs ?? {};
  return Object.entries(params).flatMap(([key, value]) => {
    if (!Object.hasOwn(known, key)) {
      return [`Unknown param "${key}". Available: ${Object.keys(known).join(', ') || 'none'}`];
    }
    const problem = checkParam(known[key], value);
    return problem ? [`Param "${key}" ${problem}`] : [];
  });
}

/**
 * Lenient resolution used while playing: fills in defaults, clamps numbers and drops invalid values.
 * Precedence for `color`: explicit param, then the global base colour, then the pattern's default.
 * Choosing a colour in either way also selects the 'base' palette unless `palette` is set explicitly.
 * Params without a spec are passed through.
 */
export function resolveParams(
  specs: ParamSpecs | undefined,
  params: Params = {},
  options: Pick<GlobalOptions, 'color'> = { color: null },
): Params {
  const out: Params = { ...params };
  const valid = (key: string, spec: ParamSpec) =>
    Object.hasOwn(params, key) && checkParam(spec, params[key]) === null;

  for (const [key, spec] of Object.entries(specs ?? {})) {
    let value: ParamValue = valid(key, spec) ? params[key] : spec.default;
    if (spec.type === 'number') {
      const n = params[key];
      if (typeof n === 'number' && !Number.isNaN(n)) value = clamp(n, spec.min, spec.max);
      if (spec.step === 1) value = Math.round(value as number);
    }
    out[key] = value;
  }

  const color = specs?.color;
  if (color?.type === 'color') {
    const explicit = valid('color', color);
    const base = !explicit && options.color !== null && isColor(options.color) ? options.color : null;
    if (base !== null) out.color = base;
    const pal = specs?.palette;
    if ((explicit || base !== null) && pal?.type === 'select' && pal.options.includes('base') && !valid('palette', pal)) {
      out.palette = 'base';
    }
  }
  return out;
}
