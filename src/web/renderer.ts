/** Draws the wall with Canvas 2D: panels lit from inside and the light they throw on the wall behind them. */
import { boundsOf, JOINT_RADIUS, SHAPES, type Panel, type Point, type ShapeId } from '../engine/index.js';

type Context = CanvasRenderingContext2D;

/** Part of the wall that is visible: the point in mm in the middle, and pixels (CSS) per mm. */
export interface View {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.02;
const MAX_SCALE = 4;
/** Free space around the panels when the view is fitted, as a share of the stage. */
const MARGIN = 0.09;
/** Pixels of the picture per pixel of the glow layer, which is blurred anyway. */
const GLOW_SCALE = 8;
/** Panels are drawn this much smaller, in mm, so that a seam shows between them. */
const SEAM = 1.6;
const CORNER = 7;
/** What an unlit panel looks like in the dim room. */
const OFF = [17, 19, 26] as const;
/** Space in pixels for the title at the top when the view is fitted. */
const TITLE = 56;
/** Additional margin while editing, for panels at the edge. */
const EDIT_MARGIN = 0.07;

/** Closed path through the points with rounded corners, moved inwards by `inset`. */
function roundedPath(points: readonly Point[], inset: number, radius: number): Path2D {
  const n = points.length;
  const inner = points.map((p, i) => {
    const a = points[(i + n - 1) % n];
    const b = points[(i + 1) % n];
    const u = { x: (p.x - a.x) / Math.hypot(p.x - a.x, p.y - a.y), y: (p.y - a.y) / Math.hypot(p.x - a.x, p.y - a.y) };
    const v = { x: (b.x - p.x) / Math.hypot(b.x - p.x, b.y - p.y), y: (b.y - p.y) / Math.hypot(b.x - p.x, b.y - p.y) };
    const k = inset / (u.x * v.y - u.y * v.x);
    return { x: p.x + (v.x - u.x) * k, y: p.y + (v.y - u.y) * k };
  });
  const path = new Path2D();
  inner.forEach((p, i) => {
    const b = inner[(i + 1) % n];
    if (i === 0) path.moveTo((p.x + b.x) / 2, (p.y + b.y) / 2);
    const next = inner[(i + 1) % n];
    const after = inner[(i + 2) % n];
    path.arcTo(next.x, next.y, (next.x + after.x) / 2, (next.y + after.y) / 2, radius);
  });
  path.closePath();
  return path;
}

interface Look {
  face: Path2D;
  /** Radius of the light on the panel and on the wall behind it. */
  size: number;
  glow: number;
}

const LOOKS = Object.fromEntries(
  Object.values(SHAPES).map(({ id, outline }) => {
    const line = id === 'line';
    const size = Math.max(...outline.map((p) => Math.hypot(p.x, p.y)));
    return [id, { face: roundedPath(outline, line ? 0 : SEAM, line ? 9 : CORNER), size, glow: line ? 190 : id === 'elements-hexagon' ? 150 : size * 2.1 }];
  }),
) as Record<ShapeId, Look>;

/** The outline of a panel in its own coordinates, for drawing on top of it. */
export const facePath = (shape: ShapeId): Path2D => LOOKS[shape].face;

/** Brown grain for Elements. */
function woodTexture(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#4a3323';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) {
    const y = (i * 97.3) % 256;
    const wave = 2 + (i % 5);
    ctx.strokeStyle = i % 3 ? 'rgba(28, 16, 9, 0.35)' : 'rgba(150, 108, 74, 0.28)';
    ctx.lineWidth = 0.6 + (i % 4) * 0.5;
    ctx.beginPath();
    for (let x = 0; x <= 256; x += 16) ctx.lineTo(x, y + wave * Math.sin((x / 256) * Math.PI * 2 + i));
    ctx.stroke();
  }
  return canvas;
}

const css = (r: number, g: number, b: number, a = 1) => `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;

export class WallRenderer {
  readonly canvas = document.createElement('canvas');
  /** Called after each picture, in wall coordinates (mm, y up), to draw on top. */
  overlay: ((ctx: Context, view: View) => void) | null = null;
  /** Lets the editor take a pointer that goes down on the canvas; otherwise it moves the view. */
  onPointerDown: ((event: PointerEvent) => boolean) | null = null;

  private readonly ctx: Context;
  private readonly glow = document.createElement('canvas');
  private readonly glowCtx: Context;
  private readonly wood: CanvasPattern;
  /** The panels that the frames are for, and index of the first zone by panel id. */
  private layout: readonly Panel[] = [];
  private firstZone = new Map<string, number>();
  /** Shown instead of `layout` while the editor changes it. */
  private preview: readonly Panel[] | null = null;

  private target = new Uint8Array(0);
  private shown = new Float32Array(0);
  private view: View = { x: 0, y: 0, scale: 0.5 };
  /** The view follows the layout until the user moves it. */
  private following = true;
  private goal: View | null = null;
  /** Covers the lower part of the canvas; the wall is fitted above it. */
  private toolbar: HTMLElement | null = null;
  private width = 1;
  private height = 1;
  private ratio = 1;
  private requested = false;
  private readonly fps: HTMLElement | null = null;
  private times: number[] = [];

  constructor(private readonly host: HTMLElement) {
    const ctx = this.canvas.getContext('2d', { alpha: false });
    const glowCtx = this.glow.getContext('2d');
    if (!ctx || !glowCtx) throw new Error('No 2D canvas');
    this.ctx = ctx;
    this.glowCtx = glowCtx;
    this.wood = ctx.createPattern(woodTexture(), 'repeat')!;
    host.append(this.canvas);
    if (new URLSearchParams(location.search).has('fps')) {
      this.fps = Object.assign(document.createElement('p'), { className: 'fps' });
      host.append(this.fps);
    }
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.listen();
  }

  // --- Contents ------------------------------------------------------------------------------------

  setLayout(panels: readonly Panel[]): void {
    const same = panels.length === this.layout.length && panels.every((p, i) => p === this.layout[i]);
    if (same) return;
    this.layout = panels;
    this.firstZone = new Map();
    let zones = 0;
    for (const p of panels) {
      this.firstZone.set(p.id, zones);
      zones += SHAPES[p.shape].zones.length;
    }
    this.target = new Uint8Array(zones * 3);
    this.shown = new Float32Array(zones * 3);
    if (this.following) this.fit();
    this.request();
  }

  setPreview(panels: readonly Panel[] | null): void {
    this.preview = panels;
    this.request();
  }

  /** RGB per zone. An empty frame turns everything off; one for another layout is ignored. */
  setFrame(frame: Uint8Array): void {
    if (frame.length === 0) this.target.fill(0);
    else if (frame.length === this.target.length) this.target = new Uint8Array(frame);
    else return;
    this.request();
  }

  // --- View ----------------------------------------------------------------------------------------

  resetView(): void {
    this.following = true;
    this.fit();
  }

  /** Moves the wall out of the way of a toolbar at the bottom, or back. */
  setToolbar(toolbar: HTMLElement | null): void {
    if (toolbar === this.toolbar) return;
    this.toolbar = toolbar;
    this.resetView();
  }

  /** Keeps the view where it is when the layout changes. */
  holdView(): void {
    this.following = false;
    this.goal = null;
  }

  private fit(): void {
    if (!this.layout.length) return;
    const b = boundsOf(this.layout);
    const room = 1 - 2 * (MARGIN + (this.toolbar ? EDIT_MARGIN : 0));
    const bottom = this.toolbar ? this.canvas.getBoundingClientRect().bottom - this.toolbar.getBoundingClientRect().top : 0;
    const height = Math.max(this.height - TITLE - bottom, this.height / 4);
    const scale = Math.min((this.width * room) / (b.maxX - b.minX), (height * room) / (b.maxY - b.minY), 1.2);
    this.goal = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 + (TITLE - bottom) / 2 / scale, scale };
    this.request();
  }

  /** From client coordinates of a pointer to mm on the wall. */
  toWall(clientX: number, clientY: number): Point {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: this.view.x + (clientX - r.left - r.width / 2) / this.view.scale,
      y: this.view.y - (clientY - r.top - r.height / 2) / this.view.scale,
    };
  }

  get pixelsPerMm(): number {
    return this.view.scale;
  }

  private zoomAt(clientX: number, clientY: number, factor: number): void {
    const before = this.toWall(clientX, clientY);
    this.view = { ...this.view, scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.view.scale * factor)) };
    const after = this.toWall(clientX, clientY);
    this.view.x += before.x - after.x;
    this.view.y += before.y - after.y;
    this.holdView();
    this.request();
  }

  /** Dragging moves the view, the wheel and two fingers zoom. */
  private listen(): void {
    const pointers = new Map<number, PointerEvent>();
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button > 1 || (pointers.size === 0 && e.button === 0 && this.onPointerDown?.(e))) return;
      pointers.set(e.pointerId, e);
      this.canvas.setPointerCapture(e.pointerId);
      this.canvas.classList.add('panning');
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const last = pointers.get(e.pointerId);
      if (!last) return;
      const other = [...pointers.values()].find((p) => p.pointerId !== e.pointerId);
      pointers.set(e.pointerId, e);
      const share = other ? 0.5 : 1;
      this.view.x -= ((e.clientX - last.clientX) / this.view.scale) * share;
      this.view.y += ((e.clientY - last.clientY) / this.view.scale) * share;
      this.holdView();
      if (other) {
        const distance = (p: PointerEvent) => Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY) || 1;
        this.zoomAt((e.clientX + other.clientX) / 2, (e.clientY + other.clientY) / 2, distance(e) / distance(last));
      }
      this.request();
    });
    const release = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (!pointers.size) this.canvas.classList.remove('panning');
    };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 30 : 1;
        this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * lines * 0.0014));
      },
      { passive: false },
    );
  }

  private resize(): void {
    this.width = Math.max(1, this.host.clientWidth);
    this.height = Math.max(1, this.host.clientHeight);
    this.ratio = Math.min(2, devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.ratio);
    this.canvas.height = Math.round(this.height * this.ratio);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.glow.width = Math.ceil(this.width / GLOW_SCALE);
    this.glow.height = Math.ceil(this.height / GLOW_SCALE);
    if (this.following) {
      this.fit();
      if (this.goal) this.view = this.goal;
    }
    // At once: the canvas is empty after a change of its size.
    this.draw();
  }

  // --- Drawing -------------------------------------------------------------------------------------

  request(): void {
    if (this.requested) return;
    this.requested = true;
    requestAnimationFrame((now) => {
      this.requested = false;
      this.advance();
      this.draw();
      if (this.fps) this.countFrame(now);
    });
  }

  /** Real panels change their colour smoothly, and frames arrive only 30 times per second. */
  private advance(): void {
    const { shown, target, goal, view } = this;
    let moving = false;
    for (let i = 0; i < shown.length; i++) {
      const d = target[i] - shown[i];
      if (Math.abs(d) < 0.6) shown[i] = target[i];
      else {
        shown[i] += d * 0.5;
        moving = true;
      }
    }
    if (goal) {
      const k = 0.18;
      this.view = { x: view.x + (goal.x - view.x) * k, y: view.y + (goal.y - view.y) * k, scale: view.scale * (goal.scale / view.scale) ** k };
      const away = Math.abs(goal.scale / this.view.scale - 1) + (Math.abs(goal.x - this.view.x) + Math.abs(goal.y - this.view.y)) / 2000;
      if (away < 0.001) {
        this.view = goal;
        this.goal = null;
      }
      moving = true;
    }
    if (moving) this.request();
  }

  private countFrame(now: number): void {
    this.times.push(now);
    while (this.times[0] < now - 1000) this.times.shift();
    this.fps!.textContent = `${this.times.length} fps`;
  }

  /** Colour of a zone, or a faint white for a panel that is not on the wall yet. */
  private colorOf(panel: Panel, zone: number): [number, number, number] {
    const first = this.firstZone.get(panel.id);
    if (first === undefined) return [70, 74, 84];
    const o = (first + zone) * 3;
    const c: [number, number, number] = [this.shown[o] ?? 0, this.shown[o + 1] ?? 0, this.shown[o + 2] ?? 0];
    // The eye sees a half-lit panel as nearly bright. Lifting all channels alike keeps the colour saturated.
    const peak = Math.max(...c) / 255;
    const lift = peak > 0 ? peak ** -0.28 : 1;
    return [c[0] * lift, c[1] * lift, c[2] * lift];
  }

  private place(ctx: Context, scale: number, panel?: Panel): void {
    const s = this.view.scale * scale;
    ctx.setTransform(s, 0, 0, -s, (this.width / 2) * scale - this.view.x * s, (this.height / 2) * scale + this.view.y * s);
    if (!panel) return;
    ctx.translate(panel.x, panel.y);
    ctx.rotate((panel.rotation * Math.PI) / 180);
  }

  private draw(): void {
    const { ctx } = this;
    const panels = this.preview ?? this.layout;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const wall = ctx.createLinearGradient(0, 0, 0, this.canvas.height);
    wall.addColorStop(0, '#0d0f15');
    wall.addColorStop(1, '#07080c');
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    this.drawGlow(panels);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.8;
    ctx.drawImage(this.glow, 0, 0, this.canvas.width, this.canvas.height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    this.drawJoints(panels);
    for (const panel of panels) this.drawPanel(panel);

    // A little of the light also hazes the panels themselves, as in a photo.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.16;
    ctx.drawImage(this.glow, 0, 0, this.canvas.width, this.canvas.height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (this.overlay) {
      this.place(ctx, this.ratio);
      this.overlay(ctx, this.view);
    }
  }

  /** The light on the wall, additively in low resolution. */
  private drawGlow(panels: readonly Panel[]): void {
    const { glowCtx: ctx } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, this.glow.width, this.glow.height);
    ctx.globalCompositeOperation = 'lighter';
    for (const panel of panels) {
      const { zones } = SHAPES[panel.shape];
      const { glow } = LOOKS[panel.shape];
      const strength = panel.shape === 'line' ? 0.5 : panel.shape === 'elements-hexagon' ? 0.13 : 0.34;
      this.place(ctx, 1 / GLOW_SCALE, panel);
      zones.forEach((z, i) => {
        const [r, g, b] = this.colorOf(panel, i);
        if (r + g + b < 6) return;
        const light = ctx.createRadialGradient(z.x, z.y, 0, z.x, z.y, glow);
        light.addColorStop(0, css(r, g, b, strength));
        light.addColorStop(0.3, css(r, g, b, strength * 0.6));
        light.addColorStop(0.62, css(r, g, b, strength * 0.18));
        light.addColorStop(1, css(r, g, b, 0));
        ctx.fillStyle = light;
        ctx.fillRect(z.x - glow, z.y - glow, 2 * glow, 2 * glow);
      });
    }
  }

  private drawPanel(panel: Panel): void {
    const { ctx } = this;
    const { face, size } = LOOKS[panel.shape];
    this.place(ctx, this.ratio, panel);
    if (panel.shape === 'line') this.fillLine(panel);
    else if (panel.shape === 'elements-hexagon') this.fillElements(panel);
    else {
      const [r, g, b] = this.colorOf(panel, 0);
      // Lit from the edges and diffused: almost even, a little paler in the middle, darker at the rim.
      const at = (k: number, white: number) => {
        const mix = (v: number, off: number) => Math.min(255, off * (1 - Math.max(r, g, b) / 255) + v * k + (255 - v) * white * (Math.max(r, g, b) / 255));
        return css(mix(r, OFF[0]), mix(g, OFF[1]), mix(b, OFF[2]));
      };
      const fill = ctx.createRadialGradient(0, 0, 0, 0, 0, size);
      fill.addColorStop(0, at(1, 0.14));
      fill.addColorStop(0.55, at(0.97, 0.05));
      fill.addColorStop(1, at(0.74, 0));
      ctx.fillStyle = fill;
      ctx.fill(face);
    }
    // The edge catches some light, most of all at the top.
    const edge = ctx.createLinearGradient(...this.upwards(panel, size));
    edge.addColorStop(0, 'rgba(255,255,255,0.03)');
    edge.addColorStop(1, 'rgba(255,255,255,0.2)');
    ctx.strokeStyle = edge;
    ctx.lineWidth = Math.max(1.6, 0.8 / this.view.scale);
    ctx.stroke(face);
  }

  /** From the bottom to the top of a panel as seen on the wall, in its own coordinates. */
  private upwards(panel: Panel, size: number): [number, number, number, number] {
    const a = ((90 - panel.rotation) * Math.PI) / 180;
    const [x, y] = [size * Math.cos(a), size * Math.sin(a)];
    return [-x, -y, x, y];
  }

  private fillLine(panel: Panel): void {
    const { ctx } = this;
    const { face, size } = LOOKS.line;
    const [a, b] = [this.colorOf(panel, 0), this.colorOf(panel, 1)];
    const along = (k: number, white: number) => {
      const fill = ctx.createLinearGradient(-size, 0, size, 0);
      const color = (c: readonly number[]) => {
        const m = Math.max(...c) / 255;
        const [r, g, bl] = c.map((v, i) => Math.min(255, v * k + (255 - v) * white * m + OFF[i] * (1 - m)));
        return css(r, g, bl);
      };
      fill.addColorStop(0.2, color(a));
      fill.addColorStop(0.8, color(b));
      return fill;
    };
    ctx.fillStyle = along(0.85, 0);
    ctx.fill(face);
    // The light source shows as a brighter core.
    ctx.fillStyle = along(1, 0.5);
    ctx.beginPath();
    ctx.roundRect(-size + 9, -4, 2 * size - 18, 8, 4);
    ctx.fill();
  }

  private fillElements(panel: Panel): void {
    const { ctx } = this;
    const { face } = LOOKS['elements-hexagon'];
    ctx.fillStyle = this.wood;
    ctx.fill(face);
    ctx.fillStyle = 'rgba(8, 6, 6, 0.55)';
    ctx.fill(face);
    ctx.save();
    ctx.clip(face);
    SHAPES['elements-hexagon'].zones.forEach((z, i) => {
      const [r, g, b] = this.colorOf(panel, i);
      if (r + g + b < 6) return;
      // Shines through the veneer, strongest in the corner.
      const [x, y] = [z.x * 1.45, z.y * 1.45];
      const light = ctx.createRadialGradient(x, y, 0, x, y, 118);
      light.addColorStop(0, css(r, g * 0.93, b * 0.84, 0.95));
      light.addColorStop(0.35, css(r, g * 0.86, b * 0.7, 0.55));
      light.addColorStop(1, css(r, g * 0.75, b * 0.5, 0));
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = light;
      ctx.fillRect(-120, -120, 240, 240);
    });
    // The grain stays visible in the light.
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = this.wood;
    ctx.fillRect(-120, -120, 240, 240);
    ctx.restore();
  }

  /** Connectors at the ends of light bars. */
  private drawJoints(panels: readonly Panel[]): void {
    const { ctx } = this;
    for (const panel of panels) {
      for (const port of SHAPES[panel.shape].ports) {
        if (!port.joint) continue;
        this.place(ctx, this.ratio, panel);
        ctx.beginPath();
        for (let i = 0; i < 6; i++) ctx.lineTo(port.x + JOINT_RADIUS * Math.cos((i * Math.PI) / 3 + Math.PI / 6), port.y + JOINT_RADIUS * Math.sin((i * Math.PI) / 3 + Math.PI / 6));
        ctx.closePath();
        ctx.fillStyle = '#1b1e27';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.09)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }
  }
}
