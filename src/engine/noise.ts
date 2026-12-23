/** Seeded PRNG (mulberry32) returning floats in [0,1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let r = Math.imul(a ^ (a >>> 15), a | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

let rng = createRng(1);

/** Reseeds the shared generator behind rand(). PatternRunner calls this whenever a pattern (re)starts. */
export function seedRandom(seed: number): void {
  rng = createRng(seed);
}

/** rand() -> [0,1), rand(max) -> [0,max), rand(min,max) -> [min,max). */
export function rand(a?: number, b?: number): number {
  const r = rng();
  if (a === undefined) return r;
  return b === undefined ? r * a : a + r * (b - a);
}

/** Random integer from 0 to n-1. */
export function randInt(n: number): number {
  return Math.floor(rng() * n);
}

const smooth = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

const blend = (a: number, b: number, k: number) => a + (b - a) * k;

function grad(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
}

/** Creates a smooth 3D gradient (Perlin) noise function with output in about [-1,1]. */
export function createNoise3(seed: number): (x: number, y: number, z: number) => number {
  const random = createRng(seed);
  const perm = new Uint8Array(2 * 256);
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  perm.copyWithin(256, 0, 256);

  return (x, y, z) => {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const fz = Math.floor(z);
    const X = fx & 255;
    const Y = fy & 255;
    const Z = fz & 255;
    const dx = x - fx;
    const dy = y - fy;
    const dz = z - fz;
    const u = smooth(dx);
    const v = smooth(dy);
    const w = smooth(dz);
    const A = perm[X] + Y;
    const B = perm[X + 1] + Y;
    const AA = perm[A] + Z;
    const AB = perm[A + 1] + Z;
    const BA = perm[B] + Z;
    const BB = perm[B + 1] + Z;
    return blend(
      blend(
        blend(grad(perm[AA], dx, dy, dz), grad(perm[BA], dx - 1, dy, dz), u),
        blend(grad(perm[AB], dx, dy - 1, dz), grad(perm[BB], dx - 1, dy - 1, dz), u),
        v,
      ),
      blend(
        blend(grad(perm[AA + 1], dx, dy, dz - 1), grad(perm[BA + 1], dx - 1, dy, dz - 1), u),
        blend(grad(perm[AB + 1], dx, dy - 1, dz - 1), grad(perm[BB + 1], dx - 1, dy - 1, dz - 1), u),
        v,
      ),
      w,
    );
  };
}

/** Smooth 3D noise in about [-1,1] with a fixed seed. Scale the inputs by 1 to 5 per wall unit. */
export const noise3 = createNoise3(1337);
