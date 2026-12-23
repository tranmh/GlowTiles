/** Arranging the panels by hand: dragging with snapping, turning, deleting, undo. */
import {
  attach,
  collides,
  contains,
  freePorts,
  JOINT_RADIUS,
  LAYOUT_LIMITS,
  nextPanelId,
  outlineOf,
  rotateGroup,
  SHAPES,
  snap,
  translateGroup,
  type Panel,
  type Point,
  type ShapeId,
} from '../engine/index.js';
import { facePath, type WallRenderer } from './renderer.js';

/** Distance in pixels within which a dragged panel jumps to its neighbour. */
const SNAP_PIXELS = 46;
/** Movement in pixels that turns a click into a drag. */
const DRAG_PIXELS = 4;
const TURN = 30;
const NUDGE_MM = 5;
const MAX_UNDO = 100;

export interface EditorEvents {
  /** Returns false if there is no connection. */
  commit(panels: Panel[]): boolean;
  toast(message: string): void;
  /** The selection, the history or the mode has changed. */
  changed(): void;
}

interface Drag {
  pointerId: number;
  /** The panels as they were picked up, turned if the user turned them on the way. */
  group: Panel[];
  others: Panel[];
  isNew: boolean;
  start: Point;
  startClient: Point;
  last: PointerEvent;
  moved: boolean;
  /** Where they would be dropped. */
  now: Panel[];
  valid: boolean;
  /** Selection after a click without a drag. */
  click?: () => void;
}

const clean = ({ id, shape, x, y, rotation }: Panel): Panel => ({ id, shape, x, y, rotation });
const keyOf = (panels: readonly Panel[]) => JSON.stringify(panels.map(clean));

export class Editor {
  active = false;
  /** What the editor works on: the layout of the server, or what was sent to it last. */
  private panels: Panel[] = [];
  private serverPanels: Panel[] = [];
  /** Changes that the server has not confirmed yet, oldest first. */
  private sent: string[] = [];
  private selection = new Set<string>();
  private undoStack: Panel[][] = [];
  private redoStack: Panel[][] = [];
  private drag: Drag | null = null;
  private marquee: { from: Point; to: Point; pointerId: number; before: Set<string> } | null = null;

  constructor(
    private readonly renderer: WallRenderer,
    private readonly events: EditorEvents,
  ) {
    const { canvas } = renderer;
    renderer.onPointerDown = (e) => this.active && this.pointerDown(e);
    renderer.overlay = (ctx, view) => this.active && this.drawOverlay(ctx, view.scale);
    window.addEventListener('pointermove', (e) => this.pointerMove(e));
    window.addEventListener('pointerup', (e) => this.pointerUp(e));
    window.addEventListener('pointercancel', (e) => this.drag?.pointerId === e.pointerId && this.cancel());
    // While something is being dragged, the wheel turns it instead of zooming.
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.drag) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        this.turnDrag(e.deltaY > 0 ? -TURN : TURN);
      },
      { passive: false, capture: true },
    );
    window.addEventListener('keydown', (e) => this.keyDown(e));
  }

  // --- State ---------------------------------------------------------------------------------------

  get selected(): number {
    return this.selection.size;
  }
  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  open(): void {
    this.active = true;
    // Shows the toolbar, whose height is needed next.
    this.refresh();
    this.renderer.setToolbar(document.getElementById('editor'));
  }

  close(): void {
    this.cancel();
    this.active = false;
    this.selection.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.refresh();
    this.renderer.setToolbar(null);
  }

  /** Call with the panels of every state from the server. */
  sync(panels: Panel[]): void {
    this.serverPanels = panels;
    const key = keyOf(panels);
    const echo = this.sent.indexOf(key);
    if (echo >= 0) {
      this.sent.splice(0, echo + 1);
      // Later changes are still on their way.
      if (this.sent.length) return;
      this.panels = panels;
    } else if (this.sent.length === 0 && key === keyOf(this.panels)) {
      this.panels = panels;
    } else if (this.sent.length === 0 || key !== keyOf(this.panels)) {
      this.adopt(panels);
    }
    this.refresh();
  }

  /** Something else changed the layout, or the server refused a change. */
  private adopt(panels: Panel[]): void {
    if (this.drag && this.active) this.events.toast('The layout was changed elsewhere.');
    this.drag = null;
    this.marquee = null;
    this.sent = [];
    this.undoStack = [];
    this.redoStack = [];
    this.panels = panels;
    const ids = new Set(panels.map((p) => p.id));
    for (const id of this.selection) if (!ids.has(id)) this.selection.delete(id);
  }

  /** The server refused a request: back to what it has. */
  rejected(): void {
    if (!this.sent.length) return;
    this.adopt(this.serverPanels);
    this.refresh();
  }

  private refresh(): void {
    const { drag } = this;
    const pending = this.sent.length > 0;
    this.renderer.setPreview(drag?.moved ? [...drag.others, ...drag.now] : pending ? this.panels : null);
    this.renderer.canvas.classList.toggle('editing', this.active);
    this.events.changed();
  }

  /** Makes a change, unless it is impossible. Returns whether it was made. */
  private apply(panels: Panel[], history = true): boolean {
    if (keyOf(panels) === keyOf(this.panels)) return true;
    if (!panels.length) {
      this.events.toast('The wall needs at least one panel.');
      return false;
    }
    if (panels.length > LAYOUT_LIMITS.maxPanels) {
      this.events.toast(`A wall has at most ${LAYOUT_LIMITS.maxPanels} panels.`);
      return false;
    }
    const next = panels.map(clean);
    if (!this.events.commit(next)) return false;
    if (history) {
      this.undoStack = [...this.undoStack.slice(1 - MAX_UNDO), this.panels];
      this.redoStack = [];
    }
    this.sent.push(keyOf(next));
    this.panels = next;
    return true;
  }

  // --- Commands ------------------------------------------------------------------------------------

  undo(): void {
    this.travel(this.undoStack, this.redoStack);
  }
  redo(): void {
    this.travel(this.redoStack, this.undoStack);
  }

  private travel(from: Panel[][], to: Panel[][]): void {
    this.cancel();
    const target = from.at(-1);
    const current = this.panels;
    if (!target || !this.apply(target, false)) return;
    from.pop();
    to.push(current);
    const ids = new Set(target.map((p) => p.id));
    this.selection = new Set([...this.selection].filter((id) => ids.has(id)));
    this.refresh();
  }

  remove(): void {
    if (this.drag || !this.selection.size) return;
    if (this.apply(this.panels.filter((p) => !this.selection.has(p.id)))) this.selection.clear();
    this.refresh();
  }

  selectAll(): void {
    this.selection = new Set(this.panels.map((p) => p.id));
    this.refresh();
  }

  /** Turns what is being dragged, or the selection if there is room. */
  turn(degrees = TURN): void {
    if (this.drag) return this.turnDrag(degrees);
    const [group, others] = this.split();
    if (!group.length) return;
    // To the next angle at which there is room, since most lead into a neighbour.
    for (let a = degrees; Math.abs(a) < 360; a += degrees) {
      const turned = rotateGroup(group, a);
      if (collides(turned, others)) continue;
      this.apply(this.merge(turned));
      return this.refresh();
    }
    this.events.toast('There is no room to turn this here. Drag it to a free place first.');
  }

  private nudge(dx: number, dy: number): void {
    const [group, others] = this.split();
    if (this.drag || !group.length) return;
    const moved = translateGroup(group, dx, dy);
    if (collides(moved, others)) return;
    this.apply(this.merge(moved));
    this.refresh();
  }

  /** Adds a panel at a free port, preferably of the selected panel, otherwise near the middle. */
  add(shape: ShapeId): void {
    if (this.drag) return;
    const id = nextPanelId(this.panels);
    const chosen = this.panels.filter((p) => this.selection.has(p.id));
    const byDistance = [...this.panels].sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
    for (const target of [...chosen, ...byDistance]) {
      for (const port of freePorts(target, this.panels)) {
        for (const turn of SHAPES[target.shape].ports[port].joint ? [0, 60, -60, 120, -120] : [0]) {
          const panel = attach(target, { id, shape, port, turn });
          if (collides([panel], this.panels)) continue;
          if (this.apply([...this.panels, panel])) this.selection = new Set([id]);
          return this.refresh();
        }
      }
    }
    this.events.toast('There is no free place. Drag the panel onto the wall instead.');
  }

  private split(): [group: Panel[], others: Panel[]] {
    return [this.panels.filter((p) => this.selection.has(p.id)), this.panels.filter((p) => !this.selection.has(p.id))];
  }

  /** The panels in their old order, with some of them replaced or added. */
  private merge(changed: readonly Panel[]): Panel[] {
    const byId = new Map(changed.map((p) => [p.id, p]));
    const known = new Set(this.panels.map((p) => p.id));
    return [...this.panels.map((p) => byId.get(p.id) ?? p), ...changed.filter((p) => !known.has(p.id))];
  }

  // --- Pointer -------------------------------------------------------------------------------------

  /** Starts to drag a new panel out of the palette. */
  dragNew(shape: ShapeId, e: PointerEvent): void {
    if (this.drag) return;
    const at = this.renderer.toWall(e.clientX, e.clientY);
    const panel: Panel = { id: nextPanelId(this.panels), shape, x: at.x, y: at.y, rotation: 0 };
    this.begin(e, [panel], [...this.panels], true);
    this.drag!.click = () => this.add(shape);
  }

  private begin(e: PointerEvent, group: Panel[], others: Panel[], isNew: boolean): void {
    const start = this.renderer.toWall(e.clientX, e.clientY);
    const startClient = { x: e.clientX, y: e.clientY };
    // The wall must not move away under the pointer when the layout changes.
    this.renderer.holdView();
    this.drag = { pointerId: e.pointerId, group, others, isNew, start, startClient, last: e, moved: false, now: group, valid: true };
  }

  private panelAt(point: Point): Panel | undefined {
    // Light bars are thin, so a few pixels beside them count as well.
    const slack = 8 / this.renderer.pixelsPerMm;
    return (
      this.panels.find((p) => contains(outlineOf(p), point)) ??
      this.panels.find((p) => {
        if (p.shape !== 'line') return false;
        const a = (-p.rotation * Math.PI) / 180;
        const [dx, dy] = [point.x - p.x, point.y - p.y];
        return Math.abs(dx * Math.cos(a) - dy * Math.sin(a)) < 158 && Math.abs(dx * Math.sin(a) + dy * Math.cos(a)) < Math.max(JOINT_RADIUS, slack);
      })
    );
  }

  /** Returns false to let the renderer move the view. */
  private pointerDown(e: PointerEvent): boolean {
    if (this.drag || this.marquee) return true;
    const point = this.renderer.toWall(e.clientX, e.clientY);
    const hit = this.panelAt(point);
    const several = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!hit) {
      if (!several) {
        this.selection.clear();
        this.refresh();
        return false;
      }
      this.marquee = { from: point, to: point, pointerId: e.pointerId, before: new Set(this.selection) };
      return true;
    }
    const was = this.selection.has(hit.id);
    if (!was && !several) this.selection.clear();
    this.selection.add(hit.id);
    const [group, others] = this.split();
    this.begin(e, group, others, false);
    this.drag!.click = () => {
      if (several && was) this.selection.delete(hit.id);
      if (!several) this.selection = new Set([hit.id]);
    };
    this.refresh();
    return true;
  }

  private pointerMove(e: PointerEvent): void {
    if (this.marquee?.pointerId === e.pointerId) {
      const { from, before } = this.marquee;
      const to = this.renderer.toWall(e.clientX, e.clientY);
      this.marquee.to = to;
      const inside = (p: Panel) =>
        p.x >= Math.min(from.x, to.x) && p.x <= Math.max(from.x, to.x) && p.y >= Math.min(from.y, to.y) && p.y <= Math.max(from.y, to.y);
      this.selection = new Set([...before, ...this.panels.filter(inside).map((p) => p.id)]);
      return this.refresh();
    }
    const { drag } = this;
    if (drag?.pointerId !== e.pointerId) return;
    drag.last = e;
    if (!drag.moved && Math.hypot(e.clientX - drag.startClient.x, e.clientY - drag.startClient.y) < DRAG_PIXELS) return;
    drag.moved = true;
    this.updateDrag(drag);
  }

  private updateDrag(drag: Drag): void {
    const at = this.renderer.toWall(drag.last.clientX, drag.last.clientY);
    const free = translateGroup(drag.group, at.x - drag.start.x, at.y - drag.start.y);
    // Alt places a panel freely.
    const reach = SNAP_PIXELS / this.renderer.pixelsPerMm;
    const snapped = drag.last.altKey ? null : snap(free, drag.others, reach);
    drag.now = snapped ?? free;
    drag.valid = snapped !== null || !collides(free, drag.others);
    this.refresh();
  }

  private turnDrag(degrees: number): void {
    const { drag } = this;
    if (!drag) return;
    drag.group = rotateGroup(drag.group, degrees);
    drag.moved = true;
    this.updateDrag(drag);
  }

  private pointerUp(e: PointerEvent): void {
    if (this.marquee?.pointerId === e.pointerId) {
      this.marquee = null;
      return this.refresh();
    }
    const { drag } = this;
    if (drag?.pointerId !== e.pointerId) return;
    this.drag = null;
    if (!drag.moved) drag.click?.();
    else {
      const onWall = document.elementFromPoint(e.clientX, e.clientY) === this.renderer.canvas;
      if (!onWall) {
        // Dropped on the palette or outside: as if nothing had happened.
      } else if (!drag.valid) this.events.toast('Panels must not overlap.');
      else if (this.apply(this.merge(drag.now)) && drag.isNew) this.selection = new Set([drag.now[0].id]);
    }
    this.refresh();
  }

  private cancel(): void {
    if (!this.drag && !this.marquee) return;
    this.drag = null;
    this.marquee = null;
    this.refresh();
  }

  private keyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    const typing = target instanceof HTMLInputElement || target instanceof HTMLSelectElement;
    if (!this.active || typing || document.querySelector('dialog[open]')) return;
    const command = e.ctrlKey || e.metaKey;
    const step = e.shiftKey ? 10 * NUDGE_MM : NUDGE_MM;
    const actions: Record<string, () => void> = command
      ? { z: () => (e.shiftKey ? this.redo() : this.undo()), y: () => this.redo(), a: () => this.selectAll() }
      : {
          r: () => this.turn(e.shiftKey ? -TURN : TURN),
          delete: () => this.remove(),
          backspace: () => this.remove(),
          escape: () => (this.drag || this.marquee ? this.cancel() : (this.selection.clear(), this.refresh())),
          arrowleft: () => this.nudge(-step, 0),
          arrowright: () => this.nudge(step, 0),
          arrowup: () => this.nudge(0, step),
          arrowdown: () => this.nudge(0, -step),
        };
    const action = actions[e.key.toLowerCase()];
    if (!action) return;
    e.preventDefault();
    action();
  }

  // --- Drawing -------------------------------------------------------------------------------------

  private drawOverlay(ctx: CanvasRenderingContext2D, scale: number): void {
    const { drag, marquee } = this;
    const moving = drag?.moved ? drag.now : null;
    const marked = moving ?? this.panels.filter((p) => this.selection.has(p.id));
    const bad = drag?.moved && !drag.valid;
    for (const panel of marked) {
      ctx.save();
      ctx.translate(panel.x, panel.y);
      ctx.rotate((panel.rotation * Math.PI) / 180);
      const path = facePath(panel.shape);
      if (bad) {
        ctx.fillStyle = 'rgba(255, 50, 60, 0.45)';
        ctx.fill(path);
      }
      // Dark below light, so that it can be seen on any colour.
      ctx.lineWidth = 5 / scale;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.stroke(path);
      ctx.lineWidth = 2 / scale;
      ctx.strokeStyle = bad ? '#ff5a66' : '#ffffff';
      ctx.stroke(path);
      ctx.restore();
    }
    if (marquee) {
      const { from, to } = marquee;
      ctx.lineWidth = 1 / scale;
      ctx.strokeStyle = '#ffffff';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fillRect(from.x, from.y, to.x - from.x, to.y - from.y);
      ctx.strokeRect(from.x, from.y, to.x - from.x, to.y - from.y);
    }
  }
}
