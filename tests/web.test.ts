import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_OPTIONS, defaultLayout, type GlobalOptions, type NowPlaying } from '../src/engine/index.js';
import { forgetToken, isDenied, readToken } from '../src/web/access.js';
import { Countdown } from '../src/web/countdown.js';
import { Player } from '../src/web/player.js';
import { playbackKey, type FromWorker, type ToWorker } from '../src/web/protocol.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Player', () => {
  /** Revisions on which a worker hangs, and how many more times each does. */
  let hangs: Map<number, number>;
  let workers: FakeWorker[];

  class FakeWorker {
    onmessage: ((event: { data: FromWorker }) => void) | null = null;
    started: number[] = [];
    private timer = setInterval(() => this.emit({ type: 'idle' }), 33);

    constructor() {
      workers.push(this);
      setTimeout(() => this.emit({ type: 'ready' }));
    }
    postMessage(message: ToWorker): void {
      if (message.type !== 'state') return;
      const { state } = message;
      this.started.push(state.revision);
      setTimeout(() => {
        this.emit({ type: 'begin', key: playbackKey(state), revision: state.revision });
        const left = hangs.get(state.revision) ?? 0;
        if (left > 0) {
          hangs.set(state.revision, left - 1);
          clearInterval(this.timer);
        }
      }, 1);
    }
    terminate(): void {
      clearInterval(this.timer);
    }
    private emit(data: FromWorker): void {
      this.onmessage?.({ data });
    }
  }

  const playing = (revision: number): NowPlaying => ({
    revision,
    seed: 1,
    startedAt: 0,
    source: { kind: 'panels', panels: [] },
    layout: defaultLayout(),
    options: { ...DEFAULT_OPTIONS },
    shuffleInMs: null,
  });

  function createPlayer() {
    const events = { onFrame: vi.fn(), onError: vi.fn(), onBroken: vi.fn() };
    return { player: new Player(events), events };
  }

  beforeEach(() => {
    hangs = new Map();
    workers = [];
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('document', { hidden: false, addEventListener: () => {} });
  });

  it('gives a playback that hung once a second chance', () => {
    const { player, events } = createPlayer();
    hangs.set(1, 1);
    player.setState(playing(1));
    vi.advanceTimersByTime(20_000);
    expect(workers.map((w) => w.started)).toEqual([[1], [1]]);
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('gives up after the second hang, reports it once and plays the next pattern', () => {
    const { player, events } = createPlayer();
    hangs.set(1, Infinity);
    player.setState(playing(1));
    vi.advanceTimersByTime(60_000);
    expect(workers.map((w) => w.started)).toEqual([[1], [1], []]);
    expect(events.onError).toHaveBeenCalledExactlyOnceWith('1:0', 1, expect.objectContaining({ message: expect.stringMatching(/hung/) }));
    // Goes dark once, for the failed pattern.
    expect(events.onFrame).toHaveBeenCalledExactlyOnceWith(new Uint8Array(0));

    player.setState(playing(2));
    vi.advanceTimersByTime(10_000);
    expect(workers.at(-1)!.started).toEqual([2]);
    expect(events.onError).toHaveBeenCalledOnce();
  });

  it('starts what was selected while the worker was stuck', () => {
    const { player, events } = createPlayer();
    hangs.set(1, Infinity);
    player.setState(playing(1));
    vi.advanceTimersByTime(1000);
    player.setState(playing(2));
    vi.advanceTimersByTime(20_000);
    expect(workers.map((w) => w.started)).toEqual([[1, 2], [2]]);
    expect(events.onError).not.toHaveBeenCalled();
  });
});

describe('Countdown', () => {
  const state = (shuffleInMs: number | null, options: Partial<GlobalOptions> = {}): NowPlaying => ({
    revision: 1,
    seed: 1,
    // Of a server whose clock is far off: irrelevant.
    startedAt: 4e12,
    source: { kind: 'panels', panels: [] },
    layout: defaultLayout(),
    options: { ...DEFAULT_OPTIONS, shuffleSeconds: 30, ...options },
    shuffleInMs,
  });

  it('runs down from the time the server sent, whatever happened before, but not below zero', () => {
    const c = new Countdown();
    expect(c.read(0)).toBeNull();
    // The first state this viewer gets, in the middle of a playback.
    c.sync(state(12_000), 5000);
    expect(c.read(5000)).toMatchObject({ seconds: 12, elapsed: expect.closeTo(0.6) });
    expect(c.read(9000)).toMatchObject({ seconds: 8 });
    expect(c.read(17_000)).toBe('soon');
    c.sync(state(30_000), 17_100);
    expect(c.read(18_100)).toMatchObject({ seconds: 29 });
    c.sync(state(null, { shuffle: false }), 19_000);
    expect(c.read(19_000)).toBeNull();
  });

  it('stands still while paused', () => {
    const c = new Countdown();
    c.sync(state(20_000, { speed: 0 }), 0);
    expect(c.read(500_000)).toBe('paused');
    c.sync(state(20_000), 500_000);
    expect(c.read(501_000)).toMatchObject({ seconds: 19 });
  });

  it('does not make a state look like another playback', () => {
    expect(playbackKey(state(1000))).toBe(playbackKey(state(null)));
  });
});

describe('access token', () => {
  let stored: Map<string, string>;
  let address: string;
  const open = (href: string) => {
    address = href;
    vi.stubGlobal('location', { href });
    return readToken();
  };

  beforeEach(() => {
    stored = new Map();
    vi.stubGlobal('history', { state: null, replaceState: (_state: unknown, _title: string, url: URL) => (address = url.href) });
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    });
  });

  it('moves from the address to the storage, and the address wins', () => {
    expect(open('http://localhost/')).toBeNull();
    expect(open('http://localhost/?a=1&token=x%20%26y#z')).toBe('x &y');
    expect(address).toBe('http://localhost/?a=1#z');
    expect(open(address)).toBe('x &y');
    expect(open('http://localhost/?token=new')).toBe('new');
    forgetToken();
    expect(open(address)).toBeNull();
  });

  it('stays in the address if storage is blocked', () => {
    vi.stubGlobal('sessionStorage', undefined);
    expect(open('http://localhost/?token=x')).toBe('x');
    expect(address).toContain('token=x');
  });

  it('is only denied by a 401, not by a network failure', async () => {
    const answer = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', answer);
    expect(await isDenied('x')).toBe(true);
    expect(answer).toHaveBeenCalledWith('/api/auth', expect.objectContaining({ headers: { authorization: 'Bearer x' } }));
    answer.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await isDenied('x')).toBe(false);
    answer.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await isDenied('x')).toBe(false);
  });
});
