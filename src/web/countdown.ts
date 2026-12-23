/**
 * The time until shuffle starts the next pattern. Only the server switches; each of its states says how
 * much time is left, and from then on this counts down with the clock of this computer.
 */
import type { NowPlaying } from '../engine/index.js';

export class Countdown {
  private state: NowPlaying | null = null;
  private receivedAt = 0;

  /** Call with every state as soon as it arrives. */
  sync(state: NowPlaying, now = performance.now()): void {
    this.state = state;
    this.receivedAt = now;
  }

  /**
   * Seconds to go and the elapsed part (0-1). 'soon' when the time is up but the server has not switched
   * yet, 'paused' while the animation stands still, null if shuffle is off.
   */
  read(now = performance.now()): { seconds: number; elapsed: number } | 'soon' | 'paused' | null {
    if (!this.state || this.state.shuffleInMs === null) return null;
    const { shuffleInMs, options } = this.state;
    if (options.speed === 0) return 'paused';
    const seconds = (shuffleInMs - (now - this.receivedAt)) / 1000;
    return seconds > 0 ? { seconds, elapsed: 1 - seconds / options.shuffleSeconds } : 'soon';
  }
}
