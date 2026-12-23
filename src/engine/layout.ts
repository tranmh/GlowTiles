/** Geometry of panels on the wall. Used by the server and by the editor in the viewer. */
import { isShapeId, JOINT_RADIUS, SHAPE_IDS, SHAPES, type Point, type Port, type ShapeId } from './shapes.js';
import type { Params } from './types.js';

export interface Panel {
  id: string;
  shape: ShapeId;
  /** Centre in mm; x to the right, y up. */
  x: number;
  y: number;
  /** Degrees, counter-clockwise. */
  rotation: number;
}

/** Id of a current layout that is neither a preset nor saved. */
export const UNSAVED = 'unsaved';

export interface Layout {
  id: string;
  name: string;
  /** What a preset was made with, if anything but its defaults. */
  params?: Params;
  panels: Panel[];
}

export const LAYOUT_LIMITS = { maxPanels: 200, maxCoordinate: 20_000, maxIdLength: 24 } as const;

/** Panels may overlap by this much in mm without it counting: hand-made positions are rarely exact. */
const TOLERANCE = 2;
/** Shortest common stretch of two edges, in mm, that makes neighbours. */
const MIN_CONTACT = 15;

const RAD = Math.PI / 180;
const mod = (v: number, n: number) => ((v % n) + n) % n;
/** Difference between two directions, -180 to 180. */
const turnBetween = (from: number, to: number) => mod(to - from + 180, 360) - 180;

export const roundTo = (v: number, digits: number): number => Number(v.toFixed(digits)) || 0;
const placed = (p: Panel): Panel => ({
  ...p,
  x: roundTo(p.x, 2),
  y: roundTo(p.y, 2),
  rotation: mod(roundTo(p.rotation, 2), 360),
});

type Pose = Pick<Panel, 'x' | 'y' | 'rotation'>;

/** From coordinates relative to a panel to those of the wall. */
export function toWall(panel: Pose, p: Point): Point {
  const c = Math.cos(panel.rotation * RAD);
  const s = Math.sin(panel.rotation * RAD);
  return { x: panel.x + p.x * c - p.y * s, y: panel.y + p.x * s + p.y * c };
}

export const outlineOf = (panel: Panel): Point[] => SHAPES[panel.shape].outline.map((p) => toWall(panel, p));
export const zonesOf = (panel: Panel): Point[] => SHAPES[panel.shape].zones.map((p) => toWall(panel, p));
export const portsOf = (panel: Panel): Port[] =>
  SHAPES[panel.shape].ports.map((p) => ({ ...toWall(panel, p), angle: mod(p.angle + panel.rotation, 360), joint: p.joint }));

export interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export function boundsOf(panels: readonly Panel[]): Bounds {
  const b: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const panel of panels) {
    for (const { x, y } of outlineOf(panel)) {
      b.minX = Math.min(b.minX, x);
      b.maxX = Math.max(b.maxX, x);
      b.minY = Math.min(b.minY, y);
      b.maxY = Math.max(b.maxY, y);
    }
  }
  return panels.length ? b : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
}

/** Whether a point is inside a convex, counter-clockwise outline. */
export function contains(outline: readonly Point[], { x, y }: Point): boolean {
  return outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length];
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= 0;
  });
}

/** Radius of a circle around the centre that contains the whole panel with its connectors. */
const reachOf = (shape: ShapeId): number =>
  Math.max(...[...SHAPES[shape].outline, ...SHAPES[shape].ports].map((p) => Math.hypot(p.x, p.y))) + JOINT_RADIUS;
const REACH = Object.fromEntries(SHAPE_IDS.map((id) => [id, reachOf(id)])) as Record<ShapeId, number>;
const isFar = (a: Panel, b: Panel) => Math.hypot(a.x - b.x, a.y - b.y) > REACH[a.shape] + REACH[b.shape];

/** Separating axis test on the outlines. Panels that merely touch do not overlap. */
export function overlaps(a: Panel, b: Panel): boolean {
  if (isFar(a, b)) return false;
  const outlines = [outlineOf(a), outlineOf(b)];
  for (const outline of outlines) {
    for (let i = 0; i < outline.length; i++) {
      const p = outline[i];
      const q = outline[(i + 1) % outline.length];
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      const nx = (q.y - p.y) / length;
      const ny = (p.x - q.x) / length;
      const [ra, rb] = outlines.map((o) => {
        const d = o.map((v) => v.x * nx + v.y * ny);
        return [Math.min(...d), Math.max(...d)];
      });
      if (Math.min(ra[1], rb[1]) - Math.max(ra[0], rb[0]) < TOLERANCE) return false;
    }
  }
  return true;
}

/** Whether two outlines share a stretch of an edge. */
function edgesTouch(a: readonly Point[], b: readonly Point[]): boolean {
  return a.some((p, i) => {
    const q = a[(i + 1) % a.length];
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const [ux, uy] = [(q.x - p.x) / length, (q.y - p.y) / length];
    return b.some((r, j) => {
      const s = b[(j + 1) % b.length];
      const across = (v: Point) => Math.abs((v.x - p.x) * uy - (v.y - p.y) * ux);
      if (across(r) > 2 * TOLERANCE || across(s) > 2 * TOLERANCE) return false;
      const along = [r, s].map((v) => (v.x - p.x) * ux + (v.y - p.y) * uy).sort((m, n) => m - n);
      return Math.min(length, along[1]) - Math.max(0, along[0]) >= MIN_CONTACT;
    });
  });
}

function distanceToOutline(outline: readonly Point[], { x, y }: Point): number {
  return Math.min(
    ...outline.map((p, i) => {
      const q = outline[(i + 1) % outline.length];
      const [dx, dy] = [q.x - p.x, q.y - p.y];
      const k = Math.min(1, Math.max(0, ((x - p.x) * dx + (y - p.y) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - p.x - k * dx, y - p.y - k * dy);
    }),
  );
}

function areNeighbours(a: Panel, b: Panel): boolean {
  if (isFar(a, b)) return false;
  const [ja, jb] = [a, b].map((p) => portsOf(p).filter((port) => port.joint));
  if (ja.length && jb.length) return ja.some((p) => jb.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 2 * TOLERANCE));
  if (ja.length) return ja.some((p) => distanceToOutline(outlineOf(b), p) < JOINT_RADIUS + 2 * TOLERANCE);
  if (jb.length) return areNeighbours(b, a);
  return edgesTouch(outlineOf(a), outlineOf(b));
}

/** For each panel the indexes of those that are attached to it. */
export function neighboursOf(panels: readonly Panel[]): number[][] {
  const out: number[][] = panels.map(() => []);
  for (let i = 0; i < panels.length; i++) {
    for (let j = i + 1; j < panels.length; j++) {
      if (!areNeighbours(panels[i], panels[j])) continue;
      out[i].push(j);
      out[j].push(i);
    }
  }
  return out;
}

/** Numbers of the ports of a panel that nothing is attached to yet. */
export function freePorts(panel: Panel, others: readonly Panel[]): number[] {
  const near = others.filter((o) => o.id !== panel.id && !isFar(o, panel));
  return portsOf(panel).flatMap((port, i) => {
    const probe = { x: port.x + 6 * Math.cos(port.angle * RAD), y: port.y + 6 * Math.sin(port.angle * RAD) };
    const taken = near.some(
      (o) =>
        (port.joint
          ? distanceToOutline(outlineOf(o), port) < JOINT_RADIUS + 2 * TOLERANCE
          : contains(outlineOf(o), probe)) ||
        portsOf(o).some((q) => q.joint && Math.hypot(q.x - port.x, q.y - port.y) < JOINT_RADIUS + 2 * TOLERANCE),
    );
    return taken ? [] : [i];
  });
}

/**
 * Pose of a panel whose port `ownPort` faces `port`, which is in wall coordinates. At a joint the new
 * panel may leave at an angle: `turn` is the deviation from straight on, in degrees.
 */
function poseAt(port: Port, shape: ShapeId, ownPort: number, turn = 0): Pose {
  const own = SHAPES[shape].ports[ownPort];
  const angle = port.angle + turn;
  // Two connectors become one; a connector stands in front of an edge; edges touch.
  const gap = own.joint !== port.joint ? JOINT_RADIUS : 0;
  const rotation = angle + 180 - own.angle;
  const offset = toWall({ x: 0, y: 0, rotation }, own);
  return {
    x: port.x + gap * Math.cos(angle * RAD) - offset.x,
    y: port.y + gap * Math.sin(angle * RAD) - offset.y,
    rotation,
  };
}

export interface Attachment {
  id: string;
  shape: ShapeId;
  /** Port number of the panel that is there already. */
  port: number;
  /**
   * Port of the new panel that goes there. Default: port 1 of a light bar, so that port 0 is its
   * free end; for others the one that turns the panel least against the existing one.
   */
  ownPort?: number;
  /** -120, -60, 0, 60 or 120. Only at the end of a light bar. */
  turn?: number;
}

/** A new panel attached to a port of an existing one. Throws if there is no such port. */
export function attach(target: Panel, { id, shape, port, turn = 0, ownPort = shape === 'line' ? 1 : undefined }: Attachment): Panel {
  const at = portsOf(target)[port];
  const last = SHAPES[target.shape].ports.length - 1;
  if (!at) throw new Error(`Panel "${target.id}" (${target.shape}) has the ports 0-${last}, not ${port}`);
  if (ownPort !== undefined && !SHAPES[shape].ports[ownPort]) throw new Error(`A ${shape} has the ports 0-${SHAPES[shape].ports.length - 1}, not ${ownPort}`);
  if (!(at.joint ? [-120, -60, 0, 60, 120] : [0]).includes(turn)) {
    throw new Error(at.joint ? 'turn must be -120, -60, 0, 60 or 120' : 'turn is only possible at the end of a line');
  }
  if (ownPort !== undefined) return placed({ id, shape, ...poseAt(at, shape, ownPort, turn) });
  // Equal panels in a row all point the same way, so that port 1 of each hexagon is at the top, for example.
  const poses = Array.from({ length: 360 / SHAPES[shape].symmetry }, (_, own) => placed({ id, shape, ...poseAt(at, shape, own, turn) }));
  const turned = poses.map((p) => Math.round(Math.abs(turnBetween(target.rotation, p.rotation))));
  return poses[turned.indexOf(Math.min(...turned))];
}

/** Moves panels as one rigid group, so that `reference` gets the given pose. */
function moveGroup(group: readonly Panel[], reference: Panel, pose: Pose): Panel[] {
  const rotation = pose.rotation - reference.rotation;
  return group.map((p) => {
    const at = toWall({ x: pose.x, y: pose.y, rotation }, { x: p.x - reference.x, y: p.y - reference.y });
    return placed({ ...p, ...at, rotation: p.rotation + rotation });
  });
}

/** Turns panels around the middle of the group. */
export function rotateGroup(group: readonly Panel[], degrees: number): Panel[] {
  const b = boundsOf(group);
  const pivot: Point = group.length === 1 ? group[0] : { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  return group.map((p) =>
    placed({ ...p, ...toWall({ ...pivot, rotation: degrees }, { x: p.x - pivot.x, y: p.y - pivot.y }), rotation: p.rotation + degrees }),
  );
}

export function translateGroup(group: readonly Panel[], dx: number, dy: number): Panel[] {
  return group.map((p) => placed({ ...p, x: p.x + dx, y: p.y + dy }));
}

export const collides = (group: readonly Panel[], others: readonly Panel[]): boolean =>
  group.some((a) => others.some((b) => overlaps(a, b)));

/**
 * The group shifted, and if necessary turned, so that it is attached to one of `others`: the nearest
 * free place within `reach` mm, or null. A turn costs as much as a shift by 0.7 mm per degree.
 */
export function snap(group: readonly Panel[], others: readonly Panel[], reach: number): Panel[] | null {
  const candidates: { cost: number; panel: Panel; pose: Pose }[] = [];
  for (const target of others) {
    const near = group.filter((p) => Math.hypot(p.x - target.x, p.y - target.y) < REACH[p.shape] + REACH[target.shape] + reach);
    if (!near.length) continue;
    for (const port of portsOf(target)) {
      for (const panel of near) {
        const { ports } = SHAPES[panel.shape];
        for (let own = 0; own < ports.length; own++) {
          for (const turn of port.joint ? [0, 60, -60, 120, -120] : [0]) {
            const pose = poseAt(port, panel.shape, own, turn);
            const cost = Math.hypot(pose.x - panel.x, pose.y - panel.y) + 0.7 * Math.abs(turnBetween(panel.rotation, pose.rotation));
            if (cost < reach) candidates.push({ cost, panel, pose });
          }
        }
      }
    }
  }
  candidates.sort((a, b) => a.cost - b.cost);
  for (const { panel, pose } of candidates.slice(0, 40)) {
    const moved = moveGroup(group, panel, pose);
    if (!collides(moved, others)) return moved;
  }
  return null;
}

/** The smallest unused number as an id. */
export function nextPanelId(panels: readonly Pick<Panel, 'id'>[]): string {
  const used = new Set(panels.map((p) => p.id));
  let n = 1;
  while (used.has(String(n))) n++;
  return String(n);
}

/** Problems with panels from outside, as text; an empty array means valid. */
export function validatePanels(panels: readonly Panel[]): string[] {
  const { maxPanels, maxCoordinate, maxIdLength } = LAYOUT_LIMITS;
  if (panels.length < 1 || panels.length > maxPanels) return [`A layout has 1 to ${maxPanels} panels, not ${panels.length}`];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { id, shape, x, y, rotation } of panels) {
    if (!/^[\w-]+$/.test(id) || id.length > maxIdLength) {
      problems.push(`Invalid panel id "${String(id).slice(0, 40)}": use up to ${maxIdLength} letters, digits, _ and -`);
    }
    if (seen.has(id)) problems.push(`Two panels have the id "${id}"`);
    seen.add(id);
    if (!isShapeId(shape)) problems.push(`Panel "${id}": there is no shape "${String(shape).slice(0, 40)}". Use ${SHAPE_IDS.join(', ')}`);
    if (![x, y].every((v) => Math.abs(v) <= maxCoordinate) || !Number.isFinite(rotation)) {
      problems.push(`Panel "${id}": x and y must be from -${maxCoordinate} to ${maxCoordinate} mm, rotation a number of degrees`);
    }
  }
  if (problems.length) return problems.slice(0, 5);
  for (let i = 0; i < panels.length; i++) {
    for (let j = i + 1; j < panels.length; j++) {
      if (overlaps(panels[i], panels[j])) problems.push(`Panels "${panels[i].id}" and "${panels[j].id}" overlap`);
    }
  }
  return problems.length > 5 ? [...problems.slice(0, 5), `and ${problems.length - 5} more`] : problems;
}
