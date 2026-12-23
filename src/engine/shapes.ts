/** The panels that a wall can be made of. A further product needs nothing but another entry in SHAPES. */

export interface Point {
  x: number;
  y: number;
}

/**
 * A place where another panel can be attached: a point on the outline with the direction that leads
 * outwards, in degrees counter-clockwise from +x. Relative to a panel at the origin with rotation 0.
 */
export interface Port extends Point {
  angle: number;
  /**
   * The port is the centre of a round connector (ends of light bars) instead of a point on an edge. Several
   * bars can meet there, at multiples of 60 degrees.
   */
  joint: boolean;
}

export type ShapeId = 'hexagon' | 'triangle' | 'mini-triangle' | 'square' | 'light-panel' | 'line' | 'elements-hexagon';

export interface Shape {
  id: ShapeId;
  name: string;
  family: 'Shapes' | 'Canvas' | 'Light Panels' | 'Lines' | 'Elements';
  /** Convex outline in mm, counter-clockwise, y up, with the centre at the origin. */
  outline: readonly Point[];
  /** Centres of the separately lit parts. */
  zones: readonly Point[];
  ports: readonly Port[];
  /** Smallest turn in degrees after which the shape looks the same. */
  symmetry: number;
  /** Shows warm to cool white only; colours are converted. */
  whiteOnly: boolean;
}

/** Radius of the connector at the ends of a light bar, in mm: wide enough for six bars to meet without touching. */
export const JOINT_RADIUS = 19;

const RAD = Math.PI / 180;
const polar = (radius: number, degrees: number): Point => ({
  x: radius * Math.cos(degrees * RAD),
  y: radius * Math.sin(degrees * RAD),
});

/**
 * A regular polygon. `firstEdge` is the direction of edge 0. Port i is the middle of edge i; with
 * `halves`, two more ports per edge follow, at the middle of its halves, for neighbours with half the side.
 */
function polygon(sides: number, side: number, firstEdge: number, halves = false): Pick<Shape, 'outline' | 'ports' | 'symmetry'> {
  const step = 360 / sides;
  const inner = side / 2 / Math.tan((step / 2) * RAD);
  const outer = side / 2 / Math.sin((step / 2) * RAD);
  const edges = Array.from({ length: sides }, (_, i) => firstEdge + i * step);
  const port = (angle: number, along: number): Port => {
    const middle = polar(inner, angle);
    const shift = polar(along, angle + 90);
    return { x: middle.x + shift.x, y: middle.y + shift.y, angle, joint: false };
  };
  return {
    outline: edges.map((angle) => polar(outer, angle + step / 2)),
    ports: [...edges.map((a) => port(a, 0)), ...(halves ? edges.flatMap((a) => [port(a, -side / 4), port(a, side / 4)]) : [])],
    symmetry: step,
  };
}

const CENTRE: readonly Point[] = [{ x: 0, y: 0 }];

/** Light bar: the body in mm, without the connectors at its ends. */
const BAR_LENGTH = 278;
const BAR_WIDTH = 20;
const BAR_JOINT = BAR_LENGTH / 2 + JOINT_RADIUS;

// Sizes of Shapes and Canvas are those of the real products, the others are approximate.
const LIST: readonly Shape[] = [
  { id: 'hexagon', name: 'Hexagon', family: 'Shapes', ...polygon(6, 115, 30), zones: CENTRE, whiteOnly: false },
  { id: 'triangle', name: 'Triangle', family: 'Shapes', ...polygon(3, 230, -90, true), zones: CENTRE, whiteOnly: false },
  { id: 'mini-triangle', name: 'Mini triangle', family: 'Shapes', ...polygon(3, 115, -90), zones: CENTRE, whiteOnly: false },
  { id: 'square', name: 'Square', family: 'Canvas', ...polygon(4, 150, 0), zones: CENTRE, whiteOnly: false },
  { id: 'light-panel', name: 'Light Panel', family: 'Light Panels', ...polygon(3, 240, -90), zones: CENTRE, whiteOnly: false },
  {
    id: 'line',
    name: 'Light bar',
    family: 'Lines',
    outline: [
      { x: -BAR_LENGTH / 2, y: -BAR_WIDTH / 2 },
      { x: BAR_LENGTH / 2, y: -BAR_WIDTH / 2 },
      { x: BAR_LENGTH / 2, y: BAR_WIDTH / 2 },
      { x: -BAR_LENGTH / 2, y: BAR_WIDTH / 2 },
    ],
    zones: [{ x: -BAR_LENGTH / 4, y: 0 }, { x: BAR_LENGTH / 4, y: 0 }],
    ports: [
      { x: BAR_JOINT, y: 0, angle: 0, joint: true },
      { x: -BAR_JOINT, y: 0, angle: 180, joint: true },
    ],
    symmetry: 180,
    whiteOnly: false,
  },
  {
    id: 'elements-hexagon',
    name: 'Elements hexagon',
    family: 'Elements',
    ...polygon(6, 115, 30),
    zones: Array.from({ length: 6 }, (_, i) => polar(72, i * 60)),
    whiteOnly: true,
  },
];

export const SHAPES = Object.fromEntries(LIST.map((s) => [s.id, s])) as Readonly<Record<ShapeId, Shape>>;
export const SHAPE_IDS = LIST.map((s) => s.id);

export const isShapeId = (id: unknown): id is ShapeId => typeof id === 'string' && Object.hasOwn(SHAPES, id);
