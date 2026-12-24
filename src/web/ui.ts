/** The control panel and the text over the wall. Everything shown comes from the server's messages. */
import {
  isColor,
  DEFAULT_COLOR,
  LIMITS,
  SHAPES,
  resolveParams,
  toHex,
  UNSAVED,
  type ClientMessage,
  type GlobalOptions,
  type Layout,
  type LayoutInfo,
  type NowPlaying,
  type Params,
  type ParamSpec,
  type ParamSpecs,
  type ParamValue,
  type PatternErrorInfo,
  type PatternInfo,
  type PlaySource,
} from '../engine/index.js';
import { Countdown } from './countdown.js';
import type { Editor } from './editor.js';
import { playbackKey } from './protocol.js';

export interface UIActions {
  /** Returns false if there is no connection. */
  send(message: ClientMessage): boolean;
  resetView(): void;
}

export type Status = 'connecting' | 'online' | 'offline' | 'denied';

/** At most one message per interval while a slider is dragged. */
const SEND_INTERVAL_MS = 50;
const TEXT_DELAY_MS = 300;
/** A layout starts the animation again, so not for every step of a slider. */
const LAYOUT_DELAY_MS = 150;
/** How long a control ignores incoming values after the user changed it (they may be outdated echoes). */
const HOLD_MS = 600;
const TOAST_MS = 6000;
/** Shuffle intervals to choose from, in seconds: fine steps for short ones. Claude may set any other. */
const SHUFFLE_STOPS = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600].filter(
  (s) => s >= LIMITS.minShuffleSeconds && s <= LIMITS.maxShuffleSeconds,
);
const COUNTDOWN_MS = 250;
const NARROW = matchMedia('(max-width: 760px)');

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** 'trailLength' or 'trail_length' to 'Trail length'. */
function labelOf(key: string): string {
  const words = key.replace(/[_-]+/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const hexOf = (value: unknown): string => (isColor(value) ? toHex(value) : '#000000');

/**
 * A labelled input that follows the server's value, except while the user is changing it: then the
 * latest value is remembered and applied afterwards.
 */
class Control {
  readonly row: HTMLElement;
  private latest: ParamValue | undefined;
  private editing = false;
  private heldUntil = 0;
  private timer = 0;

  constructor(
    label: string,
    description: string,
    input: HTMLInputElement | HTMLSelectElement,
    private readonly show: (value: ParamValue) => void,
    read: () => ParamValue,
    onEdit: (value: ParamValue) => void,
    ...extra: Node[]
  ) {
    input.id = `control-${Control.nextId++}`;
    const kind = input instanceof HTMLSelectElement ? 'select' : input.type;
    this.row = el('div', { className: `row row-${kind}`, title: description }, el('label', { htmlFor: input.id, textContent: label }), input, ...extra);
    if (description) input.setAttribute('aria-description', description);

    // Sliders and colour pickers fire 'input' while they are moved and 'change' at the end.
    const continuous = kind === 'range' || kind === 'color';
    const edited = () => {
      this.heldUntil = Date.now() + HOLD_MS;
      this.settleLater();
      onEdit(read());
    };
    input.addEventListener('input', () => {
      this.editing = continuous;
      edited();
    });
    const released = () => {
      if (!this.editing) return;
      this.editing = false;
      edited();
    };
    input.addEventListener('change', released);
    input.addEventListener('blur', released);
  }

  private static nextId = 0;

  /** `force` overrides an edit in progress, for when the control now belongs to another playback. */
  sync(value: ParamValue, force = false): void {
    this.latest = value;
    if (force) {
      this.editing = false;
      this.heldUntil = 0;
    }
    if (!this.editing && Date.now() >= this.heldUntil) this.show(value);
  }

  private settleLater(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (!this.editing && this.latest !== undefined) this.show(this.latest);
    }, HOLD_MS + 10);
  }
}

function sliderControl(
  label: string,
  spec: { description: string; min: number; max: number; step?: number },
  format: (v: number) => string,
  onEdit: (v: number) => void,
): Control {
  const { min, max, description } = spec;
  // Without a suggested step: about 200 positions, rounded to a power of ten.
  const step = spec.step ?? 10 ** Math.floor(Math.log10((max - min) / 100 || 1));
  const input = el('input', { type: 'range', min: String(min), max: String(max), step: String(step) });
  const output = el('output');
  const paint = (v: number) => {
    output.textContent = format(v);
    input.setAttribute('aria-valuetext', format(v));
    input.style.setProperty('--fill', `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`);
  };
  const show = (v: ParamValue) => {
    input.value = String(v);
    paint(Number(v));
  };
  const control = new Control(label, description, input, show, () => input.valueAsNumber, (v) => {
    paint(v as number);
    onEdit(v as number);
  }, output);
  output.htmlFor.add(input.id);
  return control;
}

/** A choice from fixed values that are shown under other names. */
function choiceControl<T extends string>(label: string, description: string, names: Record<T, string>, onEdit: (v: T) => void): Control {
  const input = el('select', {}, ...Object.entries<string>(names).map(([value, textContent]) => el('option', { value, textContent })));
  return new Control(label, description, input, (v) => (input.value = String(v)), () => input.value, (v) => onEdit(v as T));
}

/** A slider over a list of values. A value between them is shown as it is, with the handle at the nearest. */
function stopsControl(
  label: string,
  description: string,
  stops: readonly number[],
  format: (v: number) => string,
  onEdit: (v: number) => void,
): Control {
  const nearest = (v: number) => stops.reduce((best, s, i) => (Math.abs(s - v) < Math.abs(stops[best] - v) ? i : best), 0);
  const input = el('input', { type: 'range', min: '0', max: String(stops.length - 1), step: '1' });
  const output = el('output');
  const show = (v: ParamValue) => {
    input.value = String(nearest(Number(v)));
    output.textContent = format(Number(v));
    input.setAttribute('aria-valuetext', format(Number(v)));
    input.style.setProperty('--fill', `${(input.valueAsNumber / (stops.length - 1)) * 100}%`);
  };
  const control = new Control(label, description, input, show, () => stops[input.valueAsNumber], (v) => {
    show(v);
    onEdit(v as number);
  }, output);
  output.htmlFor.add(input.id);
  return control;
}

function colorInput(): { input: HTMLInputElement; code: HTMLElement; show: (v: ParamValue) => void } {
  const input = el('input', { type: 'color' });
  const code = el('span', { className: 'color-code' });
  const show = (v: ParamValue) => {
    input.value = hexOf(v);
    code.textContent = input.value;
  };
  return { input, code, show };
}

function paramControl(key: string, spec: ParamSpec, onEdit: (value: ParamValue) => void): Control {
  const label = labelOf(key);
  const { description } = spec;
  switch (spec.type) {
    case 'number': {
      const digits = Math.min(3, (String(spec.step ?? 0.01).split('.')[1] ?? '').length);
      return sliderControl(label, spec, (v) => String(Number(v.toFixed(digits))), onEdit);
    }
    case 'color': {
      const { input, code, show } = colorInput();
      return new Control(label, description, input, show, () => input.value, (v) => {
        code.textContent = String(v);
        onEdit(v);
      }, code);
    }
    case 'select': {
      const input = el('select', {}, ...spec.options.map((value) => el('option', { value, textContent: value })));
      return new Control(label, description, input, (v) => (input.value = String(v)), () => input.value, onEdit);
    }
    case 'boolean':
      return switchControl(label, description, onEdit);
    case 'text': {
      const input = el('input', { type: 'text', maxLength: spec.maxLength, autocomplete: 'off', spellcheck: false });
      const show = (v: ParamValue) => {
        // Assigning an equal value would still move the cursor.
        if (input.value !== v) input.value = String(v);
      };
      return new Control(label, description, input, show, () => input.value, onEdit);
    }
  }
}

function switchControl(label: string, description: string, onEdit: (value: boolean) => void, ...extra: Node[]): Control {
  const input = el('input', { type: 'checkbox' });
  input.setAttribute('role', 'switch');
  return new Control(label, description, input, (v) => (input.checked = Boolean(v)), () => input.checked, (v) => onEdit(v as boolean), ...extra);
}

/** Collects changes and hands them over merged, at most once per interval. */
class Batch<T extends object> {
  private pending: Partial<T> = {};
  private timer = 0;
  private due = 0;
  private last = 0;

  constructor(private readonly flush: (changes: Partial<T>) => void) {}

  add(changes: Partial<T>, delay = 0): void {
    Object.assign(this.pending, changes);
    const now = Date.now();
    this.due = Math.max(now + delay, this.last + SEND_INTERVAL_MS);
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      const changes = this.pending;
      this.cancel();
      this.last = Date.now();
      this.flush(changes);
    }, this.due - now);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.pending = {};
  }
}

const duration = (seconds: number) => (seconds < 120 ? `${Number(seconds.toFixed(1))} s` : `${Number((seconds / 60).toFixed(1))} min`);

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export class UI {
  private patterns: PatternInfo[] = [];
  private state: NowPlaying | null = null;
  private online = false;
  private error: { key: string; info: PatternErrorInfo } | null = null;

  private readonly paramControls = new Map<string, Control>();
  /** Pattern id and specs that `paramControls` were made for. */
  private paramsFor = '';
  private readonly paramBatch: Batch<Params>;
  private readonly optionBatch: Batch<GlobalOptions>;

  private readonly speed: Control;
  private readonly brightness: Control;
  private readonly color: Control;
  private readonly colorReset = el('button', { type: 'button', className: 'link-button', textContent: 'Pattern default' });
  private readonly shuffle: Control;
  private readonly shuffleSeconds: Control;
  private readonly shuffleWhat: Control;
  private readonly shuffleFrom: Control;
  /** Why shuffle does not change something that it is set to change. */
  private readonly shuffleNote = el('p', { className: 'note', hidden: true });
  private readonly countdown = new Countdown();
  private readonly countdownText = el('span');
  private readonly countdownBar = el('i');
  private readonly countdownNode = el('span', { className: 'countdown', hidden: true }, this.countdownText, this.countdownBar);
  private toastTimer = 0;

  private layouts: LayoutInfo[] = [];
  private editor: Editor | null = null;
  private readonly layoutControls = new Map<string, Control>();
  private layoutControlsFor = '';
  private readonly layoutBatch: Batch<Params>;

  constructor(private readonly actions: UIActions) {
    this.paramBatch = new Batch((params) => actions.send({ type: 'setParams', params: params as Params }));
    this.layoutBatch = new Batch((changes) => {
      const layout = this.state?.layout;
      if (layout) actions.send({ type: 'useLayout', layoutId: layout.id, params: { ...layout.params, ...changes } as Params });
    });
    this.optionBatch = new Batch((options) => actions.send({ type: 'setOptions', options }));

    this.speed = sliderControl(
      'Speed',
      { min: 0, max: LIMITS.maxSpeed, step: 0.05, description: 'Time multiplier; 0 pauses the animation' },
      (v) => (v === 0 ? 'Paused' : `${Number(v.toFixed(2))}×`),
      (speed) => this.optionBatch.add({ speed }),
    );
    this.brightness = sliderControl(
      'Brightness',
      { min: 0, max: 1, step: 0.01, description: 'Brightness of all panels' },
      (v) => `${Math.round(v * 100)}%`,
      (brightness) => this.optionBatch.add({ brightness }),
    );
    const { input, show } = colorInput();
    this.color = new Control(
      'Base colour',
      'Used by every pattern that has a colour parameter, unless that is set separately',
      input,
      show,
      () => input.value,
      (color) => {
        this.colorReset.disabled = false;
        this.optionBatch.add({ color: color as string });
      },
      this.colorReset,
    );
    this.colorReset.addEventListener('click', () => this.optionBatch.add({ color: null }));
    this.shuffle = switchControl(
      'Shuffle',
      'Change the pattern, the layout or both at random after a while',
      (shuffle) => this.optionBatch.add({ shuffle }),
      this.countdownNode,
    );
    this.shuffleWhat = choiceControl(
      'Change',
      'What shuffle changes',
      { patterns: 'Patterns', layouts: 'Layouts', both: 'Patterns and layouts' },
      (shuffleWhat) => this.optionBatch.add({ shuffleWhat }),
    );
    this.shuffleFrom = choiceControl(
      'Choose from',
      'What shuffle chooses from: the ready-made patterns and layouts, your saved ones, or both',
      { presets: 'Presets', saved: 'Saved', both: 'Presets and saved' },
      (shuffleFrom) => this.optionBatch.add({ shuffleFrom }),
    );
    this.shuffleSeconds = stopsControl(
      'Change every',
      'Time between two changes while shuffle is on',
      SHUFFLE_STOPS,
      duration,
      (shuffleSeconds) => this.optionBatch.add({ shuffleSeconds }),
    );
    byId('options').append(
      this.speed.row,
      this.brightness.row,
      this.color.row,
      this.shuffle.row,
      this.shuffleWhat.row,
      this.shuffleFrom.row,
      this.shuffleSeconds.row,
      this.shuffleNote,
    );
    setInterval(() => this.showCountdown(), COUNTDOWN_MS);

    byId('clear').addEventListener('click', () => actions.send({ type: 'clear' }));
    byId('reset-view').addEventListener('click', () => actions.resetView());
    byId('params-reset').addEventListener('click', () => this.resetParams());
    this.setUpPanel();
    this.setUpEditor();
    this.setStatus('connecting');
  }

  setStatus(status: Status): void {
    const node = byId('status');
    node.dataset.status = status;
    node.textContent = { connecting: 'Connecting', online: 'Live', offline: 'Offline, retrying', denied: 'No access' }[status];
    byId('denied').hidden = status !== 'denied';
    byId<HTMLFieldSetElement>('controls').disabled = status !== 'online';
    this.online = status === 'online';
    this.showCountdown();
  }

  setPatterns(patterns: PatternInfo[]): void {
    this.patterns = patterns;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.play : undefined;
    const customs = patterns.filter((p) => !p.builtin);
    byId('builtin-list').replaceChildren(...patterns.filter((p) => p.builtin).map((p) => this.patternItem(p)));
    byId('custom-list').replaceChildren(...customs.map((p) => this.patternItem(p)));
    byId('custom-section').hidden = customs.length === 0;
    if (focused !== undefined) this.playButtons().find((b) => b.dataset.play === focused)?.focus();
    if (this.state) this.update(this.state, false);
  }

  setState(state: NowPlaying): void {
    this.countdown.sync(state);
    const restarted = !this.state || playbackKey(state) !== playbackKey(this.state);
    this.state = state;
    if (restarted) {
      // Edits that were not sent yet belong to the previous pattern.
      this.paramBatch.cancel();
      this.error = null;
    }
    this.update(state, restarted);
  }

  setError(key: string, info: PatternErrorInfo): void {
    if (!this.state || playbackKey(this.state) !== key) return;
    this.error = { key, info };
    this.showNowPlaying(this.state);
  }

  /** A short message that disappears by itself. */
  toast(message: string): void {
    const node = byId('toast');
    node.textContent = message;
    node.classList.add('visible');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => node.classList.remove('visible'), TOAST_MS);
  }

  showFatal(message: string): void {
    const node = byId('fatal');
    node.textContent = message;
    node.hidden = false;
  }

  // -------------------------------------------------------------------------------------------

  private update(state: NowPlaying, restarted: boolean): void {
    const { source, options } = state;
    this.showNowPlaying(state);

    const current = this.savedId(source);
    // Shuffle must not scroll the controls away from under the user's hand.
    const inUse = byId('panel').matches(':hover, :focus-within');
    for (const button of this.playButtons()) {
      const active = button.dataset.play === current;
      if (active && !inUse && button.ariaCurrent !== 'true') button.scrollIntoView({ block: 'nearest' });
      if (active) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }

    const params = this.showParams(source, options, restarted);
    this.showLayout(state.layout);
    this.speed.sync(options.speed);
    this.brightness.sync(options.brightness);
    this.shuffle.sync(options.shuffle);
    this.shuffleSeconds.sync(options.shuffleSeconds);
    this.shuffleWhat.sync(options.shuffleWhat);
    this.shuffleFrom.sync(options.shuffleFrom);
    this.showShuffleNote();
    this.showCountdown();
    // Without a base colour, shows what the pattern uses instead.
    this.color.sync(options.color ?? (isColor(params.color) ? params.color : DEFAULT_COLOR));
    this.colorReset.disabled = options.color === null;
  }

  private showShuffleNote(): void {
    if (!this.state) return;
    const { options, layout } = this.state;
    const { shuffle, shuffleWhat, shuffleFrom } = options;
    const notes: string[] = [];
    const checkSaved = (noun: string, count: number) => {
      if (shuffleFrom !== 'saved' || count > 1) return;
      notes.push(count ? `There is only one saved ${noun}.` : `There are no saved ${noun}s yet.`);
    };
    if (shuffleWhat !== 'layouts') checkSaved('pattern', this.patterns.filter((p) => !p.builtin).length);
    if (shuffleWhat !== 'patterns') {
      if (layout.id === UNSAVED) notes.push('The layout stays, because it is not saved and would be lost.');
      else checkSaved('layout', this.layouts.filter((l) => !l.preset).length);
    }
    this.shuffleNote.textContent = notes.join(' ');
    this.shuffleNote.hidden = !shuffle || notes.length === 0;
  }

  private showCountdown(): void {
    const left = this.online ? this.countdown.read() : null;
    this.countdownNode.hidden = left === null;
    if (left === null) return;
    const waiting = typeof left === 'string';
    this.countdownNode.classList.toggle('waiting', waiting);
    this.countdownBar.style.transform = `scaleX(${waiting ? 1 : left.elapsed})`;
    let text = left === 'paused' ? 'Paused' : 'Next one soon';
    if (typeof left === 'object') {
      const s = Math.ceil(left.seconds);
      text = `Next in ${s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}`;
    }
    if (this.countdownText.textContent !== text) this.countdownText.textContent = text;
  }

  private showNowPlaying({ source }: NowPlaying): void {
    const { name, description } = this.describe(source);
    const setText = (id: string, text: string) => {
      // Unchanged text is left alone so that screen readers do not repeat it.
      const node = byId(id);
      if (node.textContent !== text) node.textContent = text;
    };
    setText('now-name', name);
    setText('now-description', description);
    document.title = `${name} · GlowTiles`;
    const info = this.error?.info;
    const where = info?.line === undefined ? '' : ` (line ${info.line})`;
    setText('now-error', info ? `${info.kind === 'syntax' ? 'Does not compile' : 'Stopped'}: ${info.message}${where}` : '');
    byId('now-error').hidden = !info;
  }

  private describe(source: PlaySource): { name: string; description: string } {
    switch (source.kind) {
      case 'builtin': {
        const info = this.patterns.find((p) => p.id === source.patternId);
        return { name: info?.name ?? source.patternId, description: info?.description ?? '' };
      }
      case 'custom': {
        const { name, description } = source.pattern;
        const note = this.savedId(source) === null ? 'Custom pattern, not saved' : '';
        return { name, description: [description, note].filter(Boolean).join(' · ') };
      }
      case 'frames':
        return {
          name: source.name || 'Frame sequence',
          description: `${plural(source.frames.length, 'frame')} at ${source.fps} fps, ${source.loop ? 'looping' : 'played once'}`,
        };
      case 'panels':
        return source.panels.length === 0
          ? { name: 'Blackout', description: 'All panels are off' }
          : { name: 'Static drawing', description: 'Panels in fixed colours' };
    }
  }

  /** Id of the entry in the pattern list that is playing, or null if it is not from the list. */
  private savedId(source: PlaySource): string | null {
    if (source.kind === 'builtin') return source.patternId;
    if (source.kind !== 'custom') return null;
    const { id } = source.pattern;
    return this.patterns.some((p) => !p.builtin && p.id === id) ? id : null;
  }

  private specsOf(source: PlaySource): ParamSpecs {
    if (source.kind === 'custom') return source.pattern.params ?? {};
    if (source.kind === 'builtin') return this.patterns.find((p) => p.id === source.patternId)?.params ?? {};
    return {};
  }

  /** Shows the values in effect, defaults included, and returns them. */
  private showParams(source: PlaySource, options: GlobalOptions, restarted: boolean): Params {
    const specs = this.specsOf(source);
    const explicit = source.kind === 'builtin' || source.kind === 'custom' ? source.params : {};
    const id = source.kind === 'builtin' ? source.patternId : source.kind === 'custom' ? `custom:${source.pattern.id}` : '';
    const paramsFor = JSON.stringify([id, specs]);
    if (paramsFor !== this.paramsFor) {
      this.paramsFor = paramsFor;
      this.paramControls.clear();
      for (const [key, spec] of Object.entries(specs)) {
        const delay = spec.type === 'text' ? TEXT_DELAY_MS : 0;
        const control = paramControl(key, spec, (value) => {
          // A slider that was being dragged when shuffle took it away belongs to the previous pattern.
          if (this.paramControls.get(key) === control) this.paramBatch.add({ [key]: value }, delay);
        });
        this.paramControls.set(key, control);
      }
      byId('params').replaceChildren(...[...this.paramControls.values()].map((c) => c.row));
    }
    const values = resolveParams(specs, explicit, options);
    for (const [key, control] of this.paramControls) control.sync(values[key], restarted);
    byId('params-section').hidden = this.paramControls.size === 0;
    // Unsetting a param takes a new playback, which only patterns from the list support.
    byId<HTMLButtonElement>('params-reset').disabled = Object.keys(explicit).length === 0 || this.savedId(source) === null;
    return values;
  }

  private resetParams(): void {
    const patternId = this.state && this.savedId(this.state.source);
    if (patternId) this.actions.send({ type: 'play', patternId });
  }

  private playButtons(): HTMLButtonElement[] {
    return [...document.querySelectorAll<HTMLButtonElement>('button[data-play]')];
  }

  private patternItem(pattern: PatternInfo): HTMLLIElement {
    const { id, name, description, builtin } = pattern;
    const play = el('button', { type: 'button', className: 'pattern', title: description, textContent: name });
    play.dataset.play = id;
    play.addEventListener('click', () => this.play(id));
    const item = el('li', {}, play);
    if (!builtin) item.append(this.deleteButton(name, () => this.confirmDelete(pattern)));
    return item;
  }

  private play(patternId: string): void {
    const source = this.state?.source;
    // Selecting the current pattern again restarts it with its settings.
    const params =
      source && this.savedId(source) === patternId && (source.kind === 'builtin' || source.kind === 'custom')
        ? source.params
        : undefined;
    this.actions.send({ type: 'play', patternId, params });
  }

  // --- Layout --------------------------------------------------------------------------------------

  setLayouts(layouts: LayoutInfo[]): void {
    this.layouts = layouts;
    const saved = layouts.filter((l) => !l.preset);
    byId('preset-list').replaceChildren(...layouts.filter((l) => l.preset).map((l) => this.layoutItem(l)));
    byId('layout-list').replaceChildren(...saved.map((l) => this.layoutItem(l)));
    byId('saved-layouts').hidden = saved.length === 0;
    if (this.state) this.showLayout(this.state.layout);
    this.showShuffleNote();
  }

  private layoutItem({ id, name, description, preset }: LayoutInfo): HTMLLIElement {
    const use = el('button', { type: 'button', className: 'pattern', title: description, textContent: name });
    use.dataset.layout = id;
    use.addEventListener('click', () => this.useLayout(id, name));
    return el('li', {}, use, ...(preset ? [] : [this.deleteButton(name, () => this.confirmDeleteLayout(id, name))]));
  }

  private useLayout(layoutId: string, name: string): void {
    const use = () => {
      // The view was held for editing; another wall should be seen as a whole.
      this.actions.send({ type: 'useLayout', layoutId });
      this.actions.resetView();
    };
    const current = this.state?.layout;
    if (current?.id !== UNSAVED) return use();
    this.ask(`Replace the current layout by “${name}”?`, `“${current.name}” is not saved and would be lost.`, 'Replace', use);
  }

  private confirmDeleteLayout(layoutId: string, name: string): void {
    this.ask(`Delete “${name}”?`, 'The saved layout is removed. This cannot be undone.', 'Delete', () =>
      this.actions.send({ type: 'deleteLayout', layoutId }),
    );
  }

  private showLayout(layout: Layout): void {
    const count = plural(layout.panels.length, 'panel');
    byId('layout-info').textContent = layout.id === UNSAVED ? `${layout.name} · ${count} · not saved` : count;
    for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-layout]')) {
      if (button.dataset.layout === layout.id) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    const info = this.layouts.find((l) => l.id === layout.id);
    const specs = info?.params ?? {};
    const key = JSON.stringify([layout.id, specs]);
    if (key !== this.layoutControlsFor) {
      this.layoutControlsFor = key;
      this.layoutBatch.cancel();
      this.layoutControls.clear();
      for (const [name, spec] of Object.entries(specs)) {
        this.layoutControls.set(name, paramControl(name, spec, (value) => this.layoutBatch.add({ [name]: value }, LAYOUT_DELAY_MS)));
      }
      byId('layout-params').replaceChildren(...[...this.layoutControls.values()].map((c) => c.row));
    }
    const values = resolveParams(specs, layout.params);
    for (const [name, control] of this.layoutControls) control.sync(values[name]);
  }

  /** Called once, when the wall can be drawn. */
  setEditor(editor: Editor): void {
    this.editor = editor;
    this.showEditor();
  }

  private setUpEditor(): void {
    byId('palette').append(
      ...Object.values(SHAPES).map(({ id, name, family, outline }) => {
        const size = Math.max(...outline.map((p) => Math.abs(p.x)), ...outline.map((p) => Math.abs(p.y))) * 1.12;
        const points = outline.map((p) => `${p.x.toFixed(1)},${(-p.y).toFixed(1)}`).join(' ');
        const button = el('button', { type: 'button', className: 'shape', title: `${name} (${family}): drag it onto the wall, or click to attach it` });
        button.innerHTML = `<svg viewBox="${-size} ${-size} ${2 * size} ${2 * size}" aria-hidden="true"><polygon points="${points}"/></svg><span>${name}</span>`;
        button.dataset.shape = id;
        button.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          // A touch would otherwise belong to the button and never reach the wall.
          button.releasePointerCapture(e.pointerId);
          this.editor?.dragNew(id, e);
        });
        // Pointers are handled by the editor; this is for the keyboard, whose clicks have no count.
        button.addEventListener('click', (e) => e.detail === 0 && this.editor?.add(id));
        return button;
      }),
    );
    const on = (id: string, action: (editor: Editor) => void) => byId(id).addEventListener('click', () => this.editor && action(this.editor));
    on('edit-layout', (editor) => {
      if (editor.active) editor.close();
      else {
        const options = this.state?.options;
        if (options?.shuffle && options.shuffleWhat !== 'patterns') {
          // It would take the layout away while it is being edited.
          this.optionBatch.add({ shuffle: false });
          this.toast('Shuffle is off now, so that the layout stays while you edit it.');
        }
        editor.open();
        if (NARROW.matches) byId('panel-toggle').click();
      }
    });
    on('edit-done', (editor) => editor.close());
    on('edit-undo', (editor) => editor.undo());
    on('edit-redo', (editor) => editor.redo());
    on('edit-turn', (editor) => editor.turn());
    on('edit-delete', (editor) => editor.remove());
    for (const id of ['edit-save', 'save-layout']) byId(id).addEventListener('click', () => this.askLayoutName());
  }

  showEditor(): void {
    const { editor } = this;
    byId('editor').hidden = !editor?.active;
    byId('edit-layout').textContent = editor?.active ? 'Stop editing' : 'Edit';
    byId<HTMLButtonElement>('edit-layout').disabled = !editor;
    if (!editor) return;
    byId<HTMLButtonElement>('edit-undo').disabled = !editor.canUndo;
    byId<HTMLButtonElement>('edit-redo').disabled = !editor.canRedo;
    byId<HTMLButtonElement>('edit-turn').disabled = byId<HTMLButtonElement>('edit-delete').disabled = editor.selected === 0;
  }

  private askLayoutName(): void {
    const dialog = byId<HTMLDialogElement>('save-dialog');
    const input = byId<HTMLInputElement>('save-name');
    const layout = this.state?.layout;
    const info = this.layouts.find((l) => l.id === layout?.id);
    input.value = info && !info.preset ? info.name : '';
    dialog.returnValue = '';
    dialog.onclose = () => {
      const name = input.value.trim();
      if (dialog.returnValue === 'save' && name) this.actions.send({ type: 'saveLayout', name });
    };
    dialog.showModal();
    input.select();
  }

  // -------------------------------------------------------------------------------------------------

  private deleteButton(name: string, action: () => void): HTMLButtonElement {
    const remove = el('button', { type: 'button', className: 'icon-button', title: `Delete ${name}` });
    remove.setAttribute('aria-label', `Delete ${name}`);
    remove.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" /></svg>';
    remove.addEventListener('click', action);
    return remove;
  }

  private confirmDelete({ id, name }: PatternInfo): void {
    this.ask(`Delete “${name}”?`, 'The saved pattern and its code are removed. This cannot be undone.', 'Delete', () =>
      this.actions.send({ type: 'deletePattern', patternId: id }),
    );
  }

  /** Asks before something is lost. */
  private ask(title: string, text: string, verb: string, action: () => void): void {
    const dialog = byId<HTMLDialogElement>('confirm-dialog');
    byId('confirm-title').textContent = title;
    byId('confirm-text').textContent = text;
    byId('confirm-ok').textContent = verb;
    dialog.returnValue = '';
    dialog.onclose = () => dialog.returnValue === 'ok' && action();
    dialog.showModal();
  }

  private setUpPanel(): void {
    const toggle = byId('panel-toggle');
    const setOpen = (open: boolean) => {
      byId('panel').hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Hide controls' : 'Show controls');
      toggle.title = open ? 'Hide controls' : 'Show controls';
    };
    toggle.addEventListener('click', () => setOpen(Boolean(byId('panel').hidden)));
    NARROW.addEventListener('change', () => setOpen(!NARROW.matches));
    setOpen(!NARROW.matches);
  }
}
