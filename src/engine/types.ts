import { LAYOUT_LIMITS, type Layout, type Panel } from './layout.js';
import type { Wall } from './wall.js';

// ---------------------------------------------------------------------------------------------
// Patterns and their parameters
// ---------------------------------------------------------------------------------------------

export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;

interface ParamSpecBase {
  description: string;
}
export interface NumberParamSpec extends ParamSpecBase {
  type: 'number';
  default: number;
  min: number;
  max: number;
  /** Suggested slider step. A step of 1 means that values are rounded to integers. */
  step?: number;
}
export interface ColorParamSpec extends ParamSpecBase {
  type: 'color';
  /** Colour string: '#rrggbb' or a colour name. */
  default: string;
}
export interface SelectParamSpec extends ParamSpecBase {
  type: 'select';
  default: string;
  options: readonly string[];
}
export interface BooleanParamSpec extends ParamSpecBase {
  type: 'boolean';
  default: boolean;
}
export interface TextParamSpec extends ParamSpecBase {
  type: 'text';
  default: string;
  maxLength: number;
}
export type ParamSpec = NumberParamSpec | ColorParamSpec | SelectParamSpec | BooleanParamSpec | TextParamSpec;
export type ParamSpecs = Record<string, ParamSpec>;

/**
 * An animation. `render` is called once per frame and draws into `wall`, whose content persists
 * between frames (call `wall.clear()` or `wall.fade()` first). `t` is the pattern time in seconds and
 * `dt` the time since the previous call; both already include the speed option. `state` is whatever
 * `init` returned. `params` always holds a valid value for each entry in `params`' specs, and may
 * change between frames.
 */
export interface Pattern<S = any> {
  id: string;
  name: string;
  description: string;
  params?: ParamSpecs;
  init?(wall: Wall, params: any): S;
  render(wall: Wall, t: number, dt: number, state: S, params: any): void;
}

/** A pattern written as code by the user or an LLM. JSON-serialisable; this is what gets saved to disk. */
export interface CustomPatternDef {
  id: string;
  name: string;
  description: string;
  /** Body of `render(wall, t, dt, state, params)`. */
  code: string;
  params?: ParamSpecs;
}

/** Pattern metadata without code, for pickers and `list_patterns`. */
export interface PatternInfo {
  id: string;
  name: string;
  description: string;
  params: ParamSpecs;
  builtin: boolean;
}

/** The colour of one panel, or of one of its zones. */
export interface PanelColor {
  /** Id of the panel in the layout. Panels that the layout does not have are ignored. */
  panel: string;
  /** Number of the zone within the panel, from 0. Default: all of them. */
  zone?: number;
  /** '#rrggbb', a colour name or [r,g,b]. */
  color: string | [number, number, number];
}

// ---------------------------------------------------------------------------------------------
// The "now playing" state: owned by the server, sent to every viewer
// ---------------------------------------------------------------------------------------------

/** What the wall shows. Everything here is plain JSON. */
export type PlaySource =
  /** A built-in pattern. */
  | { kind: 'builtin'; patternId: string; params: Params }
  /** A custom pattern, code included so that the viewer needs no lookup. */
  | { kind: 'custom'; pattern: CustomPatternDef; params: Params }
  /** An explicit frame sequence. */
  | { kind: 'frames'; name?: string; frames: PanelColor[][]; fps: number; loop: boolean }
  /** A static drawing. An empty list is a dark wall. */
  | { kind: 'panels'; panels: PanelColor[] };

/** What shuffle changes. */
export const SHUFFLE_WHAT = ['patterns', 'layouts', 'both'] as const;
export type ShuffleWhat = (typeof SHUFFLE_WHAT)[number];
/** What shuffle chooses from: what comes with GlowTiles, what the user has saved, or both. */
export const SHUFFLE_FROM = ['presets', 'saved', 'both'] as const;
export type ShuffleFrom = (typeof SHUFFLE_FROM)[number];

export interface GlobalOptions {
  /** Time multiplier, 0-5. 0 pauses. */
  speed: number;
  /** Output brightness, 0-1. */
  brightness: number;
  /**
   * Base colour applied to every pattern that has a `color` param, unless that param is set
   * explicitly. null leaves each pattern its own default colour.
   */
  color: string | null;
  /** Whether the server changes the pattern, the layout or both at random after a while. Not used by the engine. */
  shuffle: boolean;
  /** Time between two changes by shuffle. */
  shuffleSeconds: number;
  shuffleWhat: ShuffleWhat;
  /** Applies to patterns and layouts alike. */
  shuffleFrom: ShuffleFrom;
}

export const DEFAULT_OPTIONS: Readonly<GlobalOptions> = {
  speed: 1,
  brightness: 1,
  color: null,
  shuffle: true,
  shuffleSeconds: 30,
  shuffleWhat: 'patterns',
  shuffleFrom: 'presets',
};

/** One playback, as the server keeps it. */
export interface Playback {
  /**
   * Identifies one playback. The server increases it whenever the animation must start from the
   * beginning (another source, another layout, or a replay). If a viewer receives a state with an unchanged revision,
   * only `options` or `source.params` differ, and it must apply them to the running animation with
   * `runner.setOptions()` / `runner.setParams()` instead of restarting.
   */
  revision: number;
  /** Seed for rand(), so that all viewers and server snapshots show the same sequence. */
  seed: number;
  /** Date.now() of the server when this revision started. */
  startedAt: number;
  /** For built-in and custom sources, `params` holds only the values set explicitly, not the defaults. */
  source: PlaySource;
  /** The panels it is shown on. */
  layout: Layout;
  options: GlobalOptions;
}

/** What viewers receive. */
export interface NowPlaying extends Playback {
  /**
   * Milliseconds until the next change by shuffle, measured when the message is sent: a duration, so
   * that the clocks of server and viewer need not agree. Stands still while speed is 0. null if shuffle
   * is off.
   */
  shuffleInMs: number | null;
}

/** Upper bounds that the server should enforce on input. For layouts see LAYOUT_LIMITS. */
export const LIMITS = {
  maxCodeLength: 50_000,
  maxFrames: 1000,
  /** Six zones are the most that a panel has. */
  maxColorsPerFrame: LAYOUT_LIMITS.maxPanels * 6,
  maxTotalColors: 100_000,
  maxTextLength: 200,
  minFps: 0.1,
  maxFps: 60,
  maxSpeed: 5,
  minShuffleSeconds: 5,
  maxShuffleSeconds: 600,
} as const;

// ---------------------------------------------------------------------------------------------
// WebSocket messages (JSON text frames, path /ws)
// ---------------------------------------------------------------------------------------------

export interface PatternErrorInfo {
  kind: 'syntax' | 'runtime';
  message: string;
  /** 1-based position in the pattern code, when known. */
  line?: number;
  column?: number;
  /** Pattern time in seconds at which a runtime error happened. */
  time?: number;
}

/** A layout to choose from. */
export interface LayoutInfo {
  id: string;
  name: string;
  description: string;
  params: ParamSpecs;
  /** False for those saved by the user. */
  preset: boolean;
}

/** On connect the server sends `patterns`, `layouts` and then `state`; later, each again whenever it changes. */
export type ServerMessage =
  | { type: 'patterns'; patterns: PatternInfo[] }
  | { type: 'layouts'; layouts: LayoutInfo[] }
  | { type: 'state'; state: NowPlaying }
  /** A request from this client was rejected. */
  | { type: 'error'; message: string };

export type ClientMessage =
  /** Starts a built-in or saved custom pattern from the beginning. */
  | { type: 'play'; patternId: string; params?: Params }
  /** Merges params into the running pattern without restarting it. */
  | { type: 'setParams'; params: Params }
  | { type: 'setOptions'; options: Partial<GlobalOptions> }
  | { type: 'deletePattern'; patternId: string }
  | { type: 'clear' }
  /** Puts up a preset or saved layout. */
  | { type: 'useLayout'; layoutId: string; params?: Params }
  /** The panels as they are after a change in the editor. */
  | { type: 'setPanels'; panels: Panel[] }
  /** Saves the current layout under a name. */
  | { type: 'saveLayout'; name: string }
  | { type: 'deleteLayout'; layoutId: string }
  /** Reports that the pattern of the given revision failed or hung in the viewer. */
  | { type: 'patternError'; revision: number; error: PatternErrorInfo };
