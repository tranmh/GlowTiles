/** Owns the animation worker: feeds it the server's state and replaces it when a pattern hangs. */
import type { NowPlaying, PatternErrorInfo } from '../engine/index.js';
import { playbackKey, type FromWorker, type ToWorker } from './protocol.js';

/** Silence after which a pattern counts as hung. */
const HANG_MS = 2000;
const CHECK_MS = 500;

export interface PlayerEvents {
  /** RGB per zone of the current layout, or nothing at all for a dark wall. */
  onFrame(frame: Uint8Array): void;
  /** The playback failed for good; the wall stays dark until another one starts. */
  onError(key: string, revision: number, error: PatternErrorInfo): void;
  /** The worker itself could not be started. */
  onBroken(message: string): void;
}

export class Player {
  private worker!: Worker;
  private ready = false;
  /** What the worker is executing, as reported by itself. May lag behind `state` when it hangs. */
  private running: { key: string; revision: number } | null = null;
  private state: NowPlaying | null = null;
  /** The playback that failed; it is not started again. */
  private failedKey = '';
  /** The playback that hung once and was given a second chance in a fresh worker. */
  private retriedKey = '';
  private lastSign = 0;
  private lastCheck = 0;

  constructor(private readonly events: PlayerEvents) {
    this.spawn();
    setInterval(() => this.check(), CHECK_MS);
    document.addEventListener('visibilitychange', () => {
      this.lastSign = performance.now();
      this.post({ type: 'active', active: !document.hidden });
    });
  }

  setState(state: NowPlaying): void {
    this.state = state;
    if (playbackKey(state) !== this.failedKey) this.post({ type: 'state', state });
  }

  private post(message: ToWorker): void {
    this.worker.postMessage(message);
  }

  private spawn(): void {
    this.ready = false;
    this.running = null;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'glowtiles-animation' });
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      // Messages of a terminated worker may still be in the queue.
      if (worker === this.worker) this.receive(data);
    };
    worker.onerror = () => {
      // Once it runs, only stray asynchronous errors of custom code end up here; they stop nothing.
      if (worker === this.worker && !this.ready) this.events.onBroken('The animation worker could not be started. Reload the page to try again.');
    };
    if (document.hidden) this.post({ type: 'active', active: false });
  }

  private receive(message: FromWorker): void {
    this.lastSign = performance.now();
    switch (message.type) {
      case 'ready':
        this.ready = true;
        break;
      case 'begin':
        this.running = message;
        break;
      case 'frame':
        this.events.onFrame(message.frame);
        break;
      case 'error':
        this.fail(message.key, message.revision, message.error);
        break;
    }
  }

  private fail(key: string, revision: number, error: PatternErrorInfo): void {
    this.failedKey = key;
    this.events.onFrame(new Uint8Array(0));
    this.events.onError(key, revision, error);
  }

  private check(): void {
    const now = performance.now();
    // A late timer means that the page itself was busy, throttled or suspended: the worker's messages
    // may be waiting in the queue, so its silence proves nothing.
    if (now - this.lastCheck > 2 * CHECK_MS) this.lastSign = now;
    this.lastCheck = now;
    if (!this.ready || document.hidden || now - this.lastSign < HANG_MS) return;

    const hung = this.running;
    this.worker.terminate();
    this.spawn();
    // The first time may be a false alarm, e.g. when the whole machine was stalled. Only a second hang is final.
    if (hung && hung.key !== this.retriedKey) {
      this.retriedKey = hung.key;
    } else if (hung) {
      this.fail(hung.key, hung.revision, {
        kind: 'runtime',
        message: `Pattern hung: no frame for ${HANG_MS / 1000} seconds. Check for endless loops.`,
      });
    }
    // Starts the playback again, or another one that was selected while the worker was stuck.
    if (this.state) this.setState(this.state);
  }
}
