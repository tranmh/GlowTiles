/** Messages between the page (player.ts) and the animation worker (worker.ts). */
import type { NowPlaying, PatternErrorInfo, Playback } from '../engine/index.js';

export type ToWorker =
  | { type: 'state'; state: NowPlaying }
  /** False while the page is hidden: nothing needs to be drawn. */
  | { type: 'active'; active: boolean };

export type FromWorker =
  | { type: 'ready' }
  /** Sent before any code of the playback runs, so that a hang can be attributed to it. */
  | { type: 'begin'; key: string; revision: number }
  /** RGB per zone, transferred: the page owns the array. */
  | { type: 'frame'; frame: Uint8Array }
  /** Sent instead of a frame, as a sign of life, when the picture has not changed or nothing is playing. */
  | { type: 'idle' }
  | { type: 'error'; key: string; revision: number; error: PatternErrorInfo };

/**
 * Identifies a playback. The revision alone would do within one server process; startedAt also tells
 * it apart from the same revision number after a server restart.
 */
export const playbackKey = (state: Playback): string => `${state.revision}:${state.startedAt}`;
