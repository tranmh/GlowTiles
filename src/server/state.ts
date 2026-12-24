import { EventEmitter } from 'node:events';
import {
  buildPreset,
  BUILTIN_PATTERNS,
  defaultLayout,
  DEFAULT_OPTIONS,
  getBuiltinPattern,
  getLayoutPreset,
  isColor,
  LAYOUT_PRESETS,
  LIMITS,
  parseColor,
  patternInfo,
  toHex,
  UNSAVED,
  validatePanels,
  validateParams,
  type CustomPatternDef,
  type GlobalOptions,
  type Layout,
  type LayoutInfo,
  type Panel,
  type Params,
  type ParamSpecs,
  type PatternErrorInfo,
  type PatternInfo,
  type Playback,
  type PlaySource,
} from '../engine/index.js';
import { layoutIdFromName, type LayoutStore, type PatternStore } from './store.js';

/** A request that cannot be fulfilled as given; the message is meant for whoever made it. */
export class RequestError extends Error {}

function assertParams(specs: ParamSpecs | undefined, params: Params): void {
  const problems = validateParams(specs, params);
  if (problems.length) throw new RequestError(problems.join('\n'));
}

/**
 * The one wall: its panels, what is playing, the options and the lists of patterns and layouts. Every MCP
 * session and every viewer works on this object. Emits `state`, `patterns` and `layouts` after the respective
 * part has changed.
 */
export class WallState extends EventEmitter<{ state: []; patterns: []; layouts: [] }> {
  private playing: Playback;
  private error: PatternErrorInfo | null = null;
  /** Pattern time accumulated up to `clockSince`; needed because the speed may change while playing. */
  private clock = 0;
  private clockSince: number;

  /**
   * Shuffle: while it is on, the pattern, the layout or both (`shuffleWhat`) change after `shuffleSeconds`
   * of real time, to a random one of the presets, the saved ones or both (`shuffleFrom`).
   *
   * The countdown restarts at its full length when anything starts playing, when shuffle is switched on,
   * when `shuffleSeconds` changes, and with another layout if shuffle changes layouts. It stands still
   * while speed is 0; other speeds do not affect it.
   * Every state sent to a viewer contains the time left at that moment (NowPlaying.shuffleInMs).
   */
  private shuffleLeftMs: number;
  private shuffleSince: number;
  private shuffleTimer: NodeJS.Timeout | undefined;
  /** Only the instance that serves the wall runs the timer: see startShuffle(). */
  private shuffleRunning = false;

  constructor(
    private readonly store: PatternStore,
    private readonly layoutStore: LayoutStore,
  ) {
    super();

    const now = Date.now();
    this.clockSince = now;
    this.shuffleLeftMs = DEFAULT_OPTIONS.shuffleSeconds * 1000;
    this.shuffleSince = now;
    this.playing = {
      revision: 1,
      seed: newSeed(),
      startedAt: now,
      source: { kind: 'builtin', patternId: 'color-flow', params: {} },
      layout: layoutStore.loadCurrent() ?? defaultLayout(),
      options: { ...DEFAULT_OPTIONS },
    };
  }

  /** Treat as immutable: every change creates a new object. For the shuffle countdown see `shuffleInMs`. */
  get nowPlaying(): Playback {
    return this.playing;
  }

  get patterns(): PatternInfo[] {
    return [...BUILTIN_PATTERNS.map((p) => patternInfo(p, true)), ...this.store.list().map((p) => patternInfo(p, false))];
  }

  /** The error a viewer reported for the current playback, if any. */
  get viewerError(): PatternErrorInfo | null {
    return this.error;
  }

  /** Approximate pattern time in seconds that viewers are showing now. */
  get patternTime(): number {
    return this.clock + (Math.max(0, Date.now() - this.clockSince) / 1000) * this.playing.options.speed;
  }

  /** Milliseconds from now until the next change by shuffle, or null if it is off. Stands still while paused. */
  get shuffleInMs(): number | null {
    return this.playing.options.shuffle ? this.shuffleRemaining() : null;
  }

  /** Lets shuffle change the wall from now on. Until this is called, only the countdown is kept. */
  startShuffle(): void {
    this.shuffleRunning = true;
    this.scheduleShuffle();
  }

  stopShuffle(): void {
    this.shuffleRunning = false;
    clearTimeout(this.shuffleTimer);
  }

  private shuffleRemaining(): number {
    if (this.playing.options.speed === 0) return this.shuffleLeftMs;
    return Math.max(0, this.shuffleLeftMs - Math.max(0, Date.now() - this.shuffleSince));
  }

  /** Sets the countdown to `leftMs` as of now. Call after `playing` has changed. */
  private setCountdown(leftMs: number): void {
    this.shuffleLeftMs = leftMs;
    this.shuffleSince = Date.now();
    this.scheduleShuffle();
  }

  private scheduleShuffle(): void {
    clearTimeout(this.shuffleTimer);
    const { shuffle, speed } = this.playing.options;
    if (!this.shuffleRunning || !shuffle || speed === 0) return;
    this.shuffleTimer = setTimeout(() => this.shuffleNow(), this.shuffleRemaining());
    this.shuffleTimer.unref();
  }

  /** Changes what shuffle is set to change, in one step. If there is nothing else to choose, all goes on as it is. */
  private shuffleNow(): void {
    const { shuffleWhat } = this.playing.options;
    const source = shuffleWhat === 'layouts' ? undefined : this.randomSource();
    const layout = shuffleWhat === 'patterns' ? undefined : this.randomLayout();
    if (source || layout) this.restart({ ...(source && { source }), ...(layout && { layout }) });
    this.setCountdown(this.playing.options.shuffleSeconds * 1000);
    this.emit('state');
  }

  /** A random pattern other than the current one, with its default params. */
  private randomSource(): PlaySource | undefined {
    const { source, options } = this.playing;
    const current = source.kind === 'builtin' ? source.patternId : source.kind === 'custom' ? source.pattern.id : null;
    const choices: PlaySource[] = [];
    if (options.shuffleFrom !== 'saved') {
      for (const { id } of BUILTIN_PATTERNS) if (id !== current) choices.push({ kind: 'builtin', patternId: id, params: {} });
    }
    if (options.shuffleFrom !== 'presets') {
      for (const pattern of this.store.list()) if (pattern.id !== current) choices.push({ kind: 'custom', pattern, params: {} });
    }
    return pickRandom(choices);
  }

  /** A random layout other than the current one. An unsaved layout is never replaced, because it would be lost. */
  private randomLayout(): Layout | undefined {
    const { layout, options } = this.playing;
    if (layout.id === UNSAVED) return undefined;
    const choices: (() => Layout)[] = [];
    if (options.shuffleFrom !== 'saved') {
      for (const preset of LAYOUT_PRESETS) if (preset.id !== layout.id) choices.push(() => buildPreset(preset, {}));
    }
    if (options.shuffleFrom !== 'presets') {
      for (const saved of this.layoutStore.list()) if (saved.id !== layout.id) choices.push(() => saved);
    }
    return pickRandom(choices)?.();
  }

  /** Starts the animation from the beginning with another source, layout or both. */
  private restart(changes: Partial<Pick<Playback, 'source' | 'layout'>>, endShuffle = false): void {
    const now = Date.now();
    this.clock = 0;
    this.clockSince = now;
    this.error = null;
    this.playing = {
      ...this.playing,
      ...changes,
      revision: this.playing.revision + 1,
      seed: changes.source ? newSeed() : this.playing.seed,
      startedAt: now,
      options: endShuffle ? { ...this.playing.options, shuffle: false } : this.playing.options,
    };
    if (changes.layout) this.layoutStore.saveCurrent(changes.layout);
  }

  /**
   * Starts any source from the beginning. The caller has validated its contents. With `endShuffle`,
   * shuffle is switched off, so that the source stays until something else is requested.
   */
  playSource(source: PlaySource, endShuffle = false): void {
    this.restart({ source }, endShuffle);
    this.setCountdown(this.playing.options.shuffleSeconds * 1000);
    this.emit('state');
  }

  /** Starts a built-in or saved pattern. For `endShuffle` see playSource(). */
  play(patternId: string, params: Params = {}, endShuffle = false): PatternInfo {
    const builtin = getBuiltinPattern(patternId);
    if (builtin) {
      assertParams(builtin.params, params);
      this.playSource({ kind: 'builtin', patternId, params: { ...params } }, endShuffle);
      return patternInfo(builtin, true);
    }
    const pattern = this.store.get(patternId);
    if (!pattern) {
      throw new RequestError(
        `There is no pattern "${patternId.slice(0, 80)}". Available: ${this.patterns.map((p) => p.id).join(', ')}`,
      );
    }
    assertParams(pattern.params, params);
    this.playSource({ kind: 'custom', pattern, params: { ...params } }, endShuffle);
    return patternInfo(pattern, false);
  }

  /** The running source with the given params merged in. Changes nothing itself. */
  private withParams(params: Params): PlaySource {
    const { source } = this.playing;
    if (source.kind !== 'builtin' && source.kind !== 'custom') {
      throw new RequestError('The wall shows a drawing or frame sequence, which has no params');
    }
    const specs = source.kind === 'builtin' ? getBuiltinPattern(source.patternId)?.params : source.pattern.params;
    assertParams(specs, params);
    return { ...source, params: { ...source.params, ...params } } as PlaySource;
  }

  /** Merges params into the running pattern without restarting it. */
  setParams(params: Params): void {
    this.playing = { ...this.playing, source: this.withParams(params) };
    this.emit('state');
  }

  /**
   * Changes the given options, and params of the running pattern, without restarting the animation.
   * If anything is invalid, nothing changes.
   */
  setOptions(options: Partial<GlobalOptions>, params?: Params): void {
    const source = params ? this.withParams(params) : this.playing.source;
    const before = this.playing.options;
    const next = { ...before };
    const { speed, brightness, color, shuffle, shuffleSeconds, shuffleWhat, shuffleFrom } = options;
    if (speed !== undefined) {
      if (!(speed >= 0 && speed <= LIMITS.maxSpeed)) throw new RequestError(`speed must be from 0 to ${LIMITS.maxSpeed}`);
      next.speed = speed;
    }
    if (brightness !== undefined) {
      if (!(brightness >= 0 && brightness <= 1)) throw new RequestError('brightness must be from 0 to 1');
      next.brightness = brightness;
    }
    if (color !== undefined) {
      if (color !== null && !isColor(color)) {
        throw new RequestError('color must be "#rrggbb", a colour name such as "red", or null for each pattern\'s own');
      }
      next.color = color === null ? null : toHex(parseColor(color));
    }
    if (shuffle !== undefined) next.shuffle = shuffle;
    if (shuffleSeconds !== undefined) {
      const { minShuffleSeconds: min, maxShuffleSeconds: max } = LIMITS;
      if (!(shuffleSeconds >= min && shuffleSeconds <= max)) {
        throw new RequestError(`shuffleSeconds must be from ${min} to ${max}`);
      }
      next.shuffleSeconds = shuffleSeconds;
    }
    if (shuffleWhat !== undefined) next.shuffleWhat = shuffleWhat;
    if (shuffleFrom !== undefined) next.shuffleFrom = shuffleFrom;

    this.clock = this.patternTime;
    this.clockSince = Date.now();
    const restart = (next.shuffle && !before.shuffle) || next.shuffleSeconds !== before.shuffleSeconds;
    const left = restart ? next.shuffleSeconds * 1000 : this.shuffleRemaining();
    this.playing = { ...this.playing, source, options: next };
    this.setCountdown(left);
    this.emit('state');
  }

  /** Makes the wall dark and keeps it dark: also switches shuffle off. */
  clear(): void {
    this.playSource({ kind: 'panels', panels: [] }, true);
  }

  // --- Layout ----------------------------------------------------------------------------------

  get layouts(): LayoutInfo[] {
    return [
      ...LAYOUT_PRESETS.map(({ id, name, description, params = {} }) => ({ id, name, description, params, preset: true })),
      ...this.layoutStore.list().map(({ id, name, panels }) => ({
        id,
        name,
        description: `${panels.length} panel${panels.length === 1 ? '' : 's'}`,
        params: {},
        preset: false,
      })),
    ];
  }

  /**
   * Puts up other panels. What is playing starts again on them, because its state may refer to zones
   * that no longer exist. If shuffle changes layouts, this one stays for the full time, or with `keep`
   * until something else is requested: shuffle is switched off. Otherwise shuffle and its countdown go on.
   */
  private applyLayout(layout: Layout, keep: boolean): void {
    const { shuffleWhat, shuffleSeconds } = this.playing.options;
    const shuffled = shuffleWhat !== 'patterns';
    this.restart({ layout }, keep && shuffled);
    this.setCountdown(shuffled ? shuffleSeconds * 1000 : this.shuffleRemaining());
    this.emit('state');
  }

  /** Puts up a preset or saved layout. For `keep` see applyLayout(). */
  useLayout(id: string, params: Params = {}, keep = false): Layout {
    const preset = getLayoutPreset(id);
    const layout = preset ? undefined : this.layoutStore.get(id);
    if (!preset && !layout) {
      throw new RequestError(`There is no layout "${id.slice(0, 80)}". Available: ${this.layouts.map((l) => l.id).join(', ')}`);
    }
    assertParams(preset?.params, params);
    const next = preset ? buildPreset(preset, params) : layout!;
    const problems = validatePanels(next.panels);
    if (problems.length) throw new RequestError(problems.join('\n'));
    this.applyLayout(next, keep);
    return next;
  }

  /** Puts up the given panels, which are checked. Without a name they are a variation of the current layout. For `keep` see applyLayout(). */
  setPanels(panels: Panel[], name?: string, keep = false): Layout {
    const problems = validatePanels(panels);
    if (problems.length) throw new RequestError(problems.join('\n'));
    const { layout } = this.playing;
    const edited = layout.id === UNSAVED ? layout.name : `${layout.name.slice(0, 50)} (edited)`;
    const next = { id: UNSAVED, name: name ?? edited, panels };
    this.applyLayout(next, keep);
    return next;
  }

  /** Saves the current layout. The same name replaces an earlier one. The animation goes on. */
  saveLayout(name: string): Layout {
    const layout = { id: layoutIdFromName(name), name, panels: this.playing.layout.panels };
    this.layoutStore.save(layout);
    this.layoutStore.saveCurrent(layout);
    this.playing = { ...this.playing, layout };
    this.emit('layouts');
    this.emit('state');
    return layout;
  }

  /** Deletes a saved layout. If it is in use, its panels stay up. */
  deleteLayout(id: string): void {
    if (getLayoutPreset(id)) throw new RequestError(`"${id}" is a preset and cannot be deleted`);
    if (!this.layoutStore.delete(id)) {
      const saved = this.layoutStore.list().map((l) => l.id);
      throw new RequestError(`There is no saved layout "${id.slice(0, 80)}". Saved layouts: ${saved.join(', ') || 'none'}`);
    }
    this.emit('layouts');
    if (this.playing.layout.id !== id) return;
    const layout = { ...this.playing.layout, id: UNSAVED };
    this.layoutStore.saveCurrent(layout);
    this.playing = { ...this.playing, layout };
    this.emit('state');
  }

  // --- Saved patterns --------------------------------------------------------------------------

  getSaved(id: string): CustomPatternDef | undefined {
    return this.store.get(id);
  }

  savePattern(pattern: CustomPatternDef): void {
    this.store.save(pattern);
    this.emit('patterns');
  }

  /** Deletes a saved pattern. If it is playing, it goes on until something else is played. */
  deletePattern(id: string): void {
    if (getBuiltinPattern(id)) throw new RequestError(`"${id}" is a built-in pattern and cannot be deleted`);
    if (!this.store.delete(id)) {
      const saved = this.store.list().map((p) => p.id);
      throw new RequestError(
        `There is no saved pattern "${id.slice(0, 80)}". Saved patterns: ${saved.join(', ') || 'none'}`,
      );
    }
    this.emit('patterns');
  }

  /** Remembers an error reported by a viewer. Reports about earlier playbacks are ignored. */
  reportError(revision: number, error: PatternErrorInfo): boolean {
    if (revision !== this.playing.revision || this.error) return false;
    this.error = error;
    return true;
  }
}

/** undefined if there is nothing to choose from. */
function pickRandom<T>(items: readonly T[]): T | undefined {
  return items[Math.floor(Math.random() * items.length)];
}

function newSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}
