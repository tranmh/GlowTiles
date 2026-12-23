import type { Pattern } from '../types.js';
import { aurora, breathing, colorFlow, heartbeat, kaleidoscope, lavaLamp, oceanWaves, plasma, sunrise } from './flowing.js';
import { snake, spread, thunderstorm } from './neighbours.js';
import { comet, equalizer, fire, fireflies, fireworks, rain, ripple, twinkle } from './particles.js';

/** The 20 built-in patterns in picker order. */
export const BUILTIN_PATTERNS: readonly Pattern[] = [
  colorFlow,
  aurora,
  plasma,
  oceanWaves,
  ripple,
  rain,
  fire,
  lavaLamp,
  fireworks,
  thunderstorm,
  twinkle,
  fireflies,
  breathing,
  heartbeat,
  comet,
  snake,
  spread,
  kaleidoscope,
  equalizer,
  sunrise,
];

export function getBuiltinPattern(id: string): Pattern | undefined {
  return BUILTIN_PATTERNS.find((p) => p.id === id);
}
