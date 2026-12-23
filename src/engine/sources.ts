import { clamp } from './color.js';
import { compileCustomPattern, type FunctionCompiler } from './custom.js';
import { getBuiltinPattern } from './patterns/index.js';
import { LIMITS, type CustomPatternDef, type Params, type Pattern, type PatternInfo, type PlaySource, type PanelColor } from './types.js';
import type { Wall } from './wall.js';

function draw(wall: Wall, colors: readonly PanelColor[]): void {
  wall.clear();
  if (!colors.length) return;
  const byId = new Map(wall.panels.map((p) => [p.id, p]));
  for (const { panel, zone, color } of colors) {
    const target = byId.get(panel);
    if (!target) continue;
    if (zone === undefined) wall.setPanel(target.index, color);
    else if (zone < target.zones.length) wall.set(target.zones[zone], color);
  }
}

/** A pattern that shows fixed colours. */
export function createStaticPattern(colors: readonly PanelColor[]): Pattern {
  return {
    id: 'panels',
    name: 'Static drawing',
    description: 'Panels in fixed colours',
    render: (wall) => draw(wall, colors),
  };
}

/** A pattern that plays explicit frames. Without `loop` it stays on the last frame. */
export function createFramePattern(options: {
  frames: readonly (readonly PanelColor[])[];
  fps?: number;
  loop?: boolean;
  name?: string;
}): Pattern {
  const { frames, loop = true, name = 'Frame sequence' } = options;
  const fps = clamp(options.fps ?? 10, LIMITS.minFps, LIMITS.maxFps);
  return {
    id: 'frames',
    name,
    description: `${frames.length} frames at ${fps} fps`,
    render(wall, t) {
      if (frames.length === 0) return;
      // The epsilon absorbs rounding errors in accumulated time.
      const i = Math.floor(t * fps + 1e-6);
      draw(wall, frames[loop ? i % frames.length : Math.min(i, frames.length - 1)]);
    },
  };
}

/** Turns a play source into a runnable pattern. Throws on an unknown built-in id or a syntax error. */
export function patternFromSource(source: PlaySource, compile?: FunctionCompiler): Pattern {
  switch (source.kind) {
    case 'builtin': {
      const pattern = getBuiltinPattern(source.patternId);
      if (!pattern) throw new Error(`Unknown built-in pattern "${source.patternId}"`);
      return pattern;
    }
    case 'custom': {
      const { code, ...meta } = source.pattern;
      return compileCustomPattern(code, { ...meta, compile });
    }
    case 'frames':
      return createFramePattern(source);
    case 'panels':
      return createStaticPattern(source.panels);
  }
}

/** The explicit params of a source; empty for frames and drawings. */
export function sourceParams(source: PlaySource): Params {
  return source.kind === 'builtin' || source.kind === 'custom' ? source.params : {};
}

/** Metadata for pickers and `list_patterns`. */
export function patternInfo(pattern: Pattern | CustomPatternDef, builtin: boolean): PatternInfo {
  const { id, name, description, params = {} } = pattern;
  return { id, name, description, params, builtin };
}
