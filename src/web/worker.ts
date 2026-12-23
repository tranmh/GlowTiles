/**
 * Runs the animation. This is the only place in the viewer where custom pattern code is compiled and
 * executed: a worker has no access to the page, and the main thread can terminate it when it hangs.
 */
import { PatternError, PatternRunner, sourceParams, type NowPlaying, type PatternErrorInfo } from '../engine/index.js';
import { playbackKey, type FromWorker, type ToWorker } from './protocol.js';

const FRAME_MS = 1000 / 30;

let runner: PatternRunner | null = null;
let key = '';
let revision = 0;
let active = true;
/** What the page shows, unless `shown` is false. The frames themselves are transferred to it. */
let previous = new Uint8Array(0);
let shown = false;
let last = performance.now();
let next = last;

function post(message: FromWorker, transfer: Transferable[] = []): void {
  self.postMessage(message, { transfer });
}

function guarded(action: () => void): void {
  try {
    action();
  } catch (e) {
    runner = null;
    const error: PatternErrorInfo =
      e instanceof PatternError ? e.toInfo() : { kind: 'runtime', message: e instanceof Error ? e.message : String(e) };
    post({ type: 'error', key, revision, error });
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function applyState(state: NowPlaying): void {
  if (playbackKey(state) === key) {
    guarded(() => {
      runner?.setOptions(state.options);
      runner?.setParams(sourceParams(state.source));
    });
    return;
  }
  runner = null;
  shown = false;
  key = playbackKey(state);
  revision = state.revision;
  post({ type: 'begin', key, revision });
  guarded(() => {
    runner = PatternRunner.fromState(state);
  });
  last = performance.now();
}

function tick(): void {
  const now = performance.now();
  if (active) {
    if (runner) {
      const current = runner;
      guarded(() => {
        const output = current.step((now - last) / 1000);
        // A paused or static picture is not sent and drawn over and over again.
        if (shown && sameBytes(output, previous)) {
          post({ type: 'idle' });
          return;
        }
        shown = true;
        // The runner reuses its buffer, so copies are kept and transferred.
        previous = output.slice();
        const frame = output.slice();
        post({ type: 'frame', frame }, [frame.buffer]);
      });
    } else {
      post({ type: 'idle' });
    }
  }
  last = now;
  // Keeps an even pace, but does not try to catch up after a delay.
  next = Math.max(next + FRAME_MS, performance.now());
  setTimeout(tick, next - performance.now());
}

self.addEventListener('message', ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'state') applyState(data.state);
  else active = data.active;
});

post({ type: 'ready' });
tick();
