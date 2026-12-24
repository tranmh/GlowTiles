import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  BUILTIN_PATTERNS,
  DEFAULT_OPTIONS,
  buildPreset,
  getLayoutPreset,
  LAYOUT_PRESETS,
  LIMITS,
  validatePanels,
  type ClientMessage,
  type CustomPatternDef,
  type Playback,
  type ServerMessage,
} from '../src/engine/index.js';
import { clearTextWarning, loadConfig, type Config } from '../src/server/config.js';
import { startServer } from '../src/server/http.js';
import { createMcpServer } from '../src/server/mcp.js';
import { connectToRunning, createProxyServer, isGlowTilesRunning } from '../src/server/proxy.js';
import { slowSandboxWarning, takeSnapshot, validatePattern } from '../src/server/sandbox.js';
import { WallState } from '../src/server/state.js';
import { idFromName, isSafeId, layoutIdFromName, LayoutStore, PatternStore } from '../src/server/store.js';

const tmp = mkdtempSync(join(tmpdir(), 'glowtiles-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let dataDir: string;
let state: WallState;
const createState = () => new WallState(new PatternStore(dataDir), new LayoutStore(dataDir));
beforeEach(() => {
  dataDir = mkdtempSync(join(tmp, 'data-'));
  state = createState();
  // On by default; only the shuffle tests want the pattern to change by itself.
  state.setOptions({ shuffle: false });
});

const pattern = (code: string, extra: Partial<CustomPatternDef> = {}): CustomPatternDef => ({
  id: 'test',
  name: 'Test',
  description: '',
  code,
  ...extra,
});

function config(extra: Partial<Config> = {}): Config {
  return { ...loadConfig({ GLOWTILES_NO_OPEN: '1', GLOWTILES_DATA_DIR: dataDir }), port: 0, ...extra };
}

async function start(extra: Partial<Config> = {}) {
  const server = await startServer(config(extra), state);
  cleanups.push(server.close);
  return server;
}

async function connect(transport: Parameters<Client['connect']>[0]): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  cleanups.push(() => client.close());
  return client;
}

async function connectInMemory(): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer({ state, viewerUrl: () => 'http://viewer/', viewerCount: () => 0 }).connect(b);
  return connect(a);
}

const connectHttp = (url: string, token?: string) =>
  connect(
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
      requestInit: token ? { headers: { authorization: `Bearer ${token}` } } : undefined,
    }),
  );

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const [content] = result.content as { type: string; text: string }[];
  return { text: content.text, isError: result.isError === true };
}

/** Raw request, because fetch() does not allow setting Host. */
function request(url: string, options: http.RequestOptions = {}, body?: string) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((done, fail) => {
    const req = http.request(url, options, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d));
      res.on('end', () => done({ status: res.statusCode!, body: text, headers: res.headers }));
    });
    req.on('error', fail);
    req.end(body);
  });
}

/** A viewer that collects messages. */
async function openViewer(url: string, options: WebSocket.ClientOptions = {}) {
  const ws = new WebSocket(`${url.replace('http', 'ws')}`, options);
  cleanups.push(() => ws.terminate());
  const messages: ServerMessage[] = [];
  ws.on('message', (data) => messages.push(JSON.parse(String(data))));
  await new Promise((done, fail) => ws.once('open', done).once('error', fail));
  return {
    messages,
    send: (message: ClientMessage) => ws.send(JSON.stringify(message)),
    sendRaw: (text: string) => ws.send(text),
    waitFor: <T extends ServerMessage['type']>(type: T, match: (m: Extract<ServerMessage, { type: T }>) => boolean = () => true) =>
      expect.poll(() => messages.some((m) => m.type === type && match(m as never))).toBe(true),
  };
}

const connectionError = (url: string, options?: WebSocket.ClientOptions) =>
  openViewer(url, options).then(
    () => 'connected',
    (e: Error) => e.message,
  );

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } },
});
const MCP_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

describe('config', () => {
  it('refuses a non-loopback host without a token', async () => {
    expect(() => loadConfig({ GLOWTILES_HOST: '0.0.0.0' })).toThrow(/GLOWTILES_TOKEN/);
    expect(loadConfig({ GLOWTILES_HOST: '0.0.0.0', GLOWTILES_TOKEN: 'x' }).host).toBe('0.0.0.0');
    await expect(startServer(config({ host: '0.0.0.0' }), state)).rejects.toThrow(/Refusing/);
  });

  it('warns about clear text on the network', () => {
    expect(clearTextWarning(config())).toBeNull();
    expect(clearTextWarning(config({ host: '0.0.0.0', token: 'x' }))).toMatch(/unencrypted/);
    expect(clearTextWarning(config({ host: '0.0.0.0', token: 'x', tls: { cert: '', key: '' } }))).toBeNull();
  });

  it('rejects a bad port and incomplete TLS settings', () => {
    expect(() => loadConfig({ GLOWTILES_PORT: 'abc' })).toThrow(/GLOWTILES_PORT/);
    expect(() => loadConfig({ GLOWTILES_TLS_CERT: 'cert.pem' })).toThrow(/both/);
  });
});

describe('store', () => {
  it('accepts only safe ids and never shadows a built-in', () => {
    const store = new PatternStore(dataDir);
    for (const id of ['../evil', 'a/b', 'a\\b', '', '.', 'A', 'a.json', 'a'.repeat(65), 'rain']) {
      expect(() => store.save(pattern('', { id })), id).toThrow();
    }
    expect(existsSync(join(dataDir, 'patterns'))).toBe(false);
  });

  it('derives safe ids from names', () => {
    expect(idFromName('Red Comet!')).toBe('red-comet');
    expect(idFromName('Rain')).toBe('custom-rain');
    expect(idFromName('Grün')).toBe('grun');
    for (const name of ['../../etc/passwd', '炎', '---', 'x'.repeat(60)]) expect(isSafeId(idFromName(name)), name).toBe(true);
    expect(idFromName('炎')).not.toBe(idFromName('水'));
  });

  it('persists layouts and the current one, and ignores broken files', () => {
    const layout = { id: 'mine', name: 'Mine', panels: [{ id: '1', shape: 'line' as const, x: 1, y: 2, rotation: 60 }] };
    const first = new LayoutStore(dataDir);
    expect(first.loadCurrent()).toBeNull();
    first.save(layout);
    first.saveCurrent(layout);
    expect(() => first.save({ ...layout, id: 'honeycomb' })).toThrow(/built-in/);
    const dir = join(dataDir, 'layouts');
    writeFileSync(join(dir, 'broken.json'), '[');
    writeFileSync(join(dir, 'empty.json'), JSON.stringify({ ...layout, id: 'empty', panels: [] }));
    writeFileSync(join(dir, 'twice.json'), JSON.stringify({ ...layout, id: 'twice', panels: [layout.panels[0], { ...layout.panels[0], id: '2' }] }));
    const second = new LayoutStore(dataDir);
    expect(second.list()).toEqual([layout]);
    expect(second.loadCurrent()).toEqual(layout);
    writeFileSync(join(dataDir, 'current-layout.json'), '{"id":"x"}');
    expect(second.loadCurrent()).toBeNull();
    expect(createState().nowPlaying.layout.id).toBe('honeycomb');
    expect(layoutIdFromName('Honeycomb')).toBe('custom-honeycomb');
    expect(layoutIdFromName('Unsaved')).toBe('custom-unsaved');
  });

  it('persists patterns and ignores broken files', () => {
    const saved = pattern('wall.fill("red")', { id: 'mine', name: 'Mine' });
    new PatternStore(dataDir).save(saved);
    const dir = join(dataDir, 'patterns');
    writeFileSync(join(dir, 'broken.json'), '{');
    writeFileSync(join(dir, 'renamed.json'), JSON.stringify(saved));
    writeFileSync(join(dir, 'rain.json'), JSON.stringify({ ...saved, id: 'rain' }));
    const store = new PatternStore(dataDir);
    expect(store.list()).toEqual([saved]);
    expect(store.delete('mine')).toBe(true);
    expect(store.delete('../renamed')).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['broken.json', 'rain.json', 'renamed.json']);
  });
});

describe('sandbox', () => {
  const tryOut = (code: string) => validatePattern(pattern(code), state.nowPlaying.layout);
  const errorOf = (code: string) => {
    const result = tryOut(code);
    return result.ok ? null : result.error;
  };

  it('reports syntax and runtime errors with their position', () => {
    expect(errorOf('wall.clear();\nconst = 3;')).toMatch(/Syntax error[^]*line 2[^]*const = 3/);
    expect(errorOf('wall.clear();\nfoo.bar();')).toMatch(/Runtime error at line 2[^]*foo is not defined[^]*foo\.bar/);
    expect(errorOf('if (t > 2) throw new Error("late")')).toMatch(/late/);
  });

  it('explains code that ends too early without mentioning the wrapper', () => {
    for (const code of ['wall.set(1,1,', 'if (t > 1) {\n  wall.clear();', 'const a = [1, 2', 'wall.clear();\nconst s = `abc', 'const a =']) {
      const error = errorOf(code);
      expect(error, code).toMatch(new RegExp(`ends unexpectedly after line ${code.split('\n').length}: .*not closed`));
      expect(error, code).not.toMatch(/Unexpected (token|end)/);
    }
    expect(errorOf('wall.clear(); }')).toMatch(/closing brace "}" without/);
    expect(errorOf('wall.set(1,1')).toMatch(/missing \) after argument list\nAt line 1/);
  });

  it('stops endless loops, also in promise callbacks', () => {
    expect(errorOf('while (true) {}')).toMatch(/Timeout/);
    expect(errorOf('if (t > 1) Promise.resolve().then(() => { while (true) {} })')).toMatch(/Timeout/);
  }, 15_000);

  it('rejects patterns that are too slow', () => {
    expect(errorOf('let x = 0; for (let i = 0; i < 2e8; i++) x += Math.sin(i);')).toMatch(/Too slow|Timeout/);
  }, 15_000);

  it('does not slow down globals such as Math', () => {
    const code = `let v = 0; for (let i = 0; i < 60000; i++) v += Math.sin(i + t) + Math.cos(i * t) + Math.abs(i); wall.fill([Math.abs(v) % 255, 50, 0]);`;
    expect(tryOut(code)).toMatchObject({ ok: true });
  });

  it('also tries code on another layout', () => {
    state.useLayout('grid');
    expect(errorOf('wall.fill("red"); wall.zones[40].x;')).toMatch(/not on a test layout[^]*Runtime error/);
    expect(errorOf('wall.fill("red"); wall.panels[0].neighbours[0].toFixed();')).toMatch(/not on a test layout/);
  });

  it('warns if this Node.js version makes patterns slow', () => {
    expect(slowSandboxWarning()).toBeNull();
    const { constants } = vm;
    cleanups.push(() => Object.assign(vm, { constants }));
    Object.assign(vm, { constants: {} });
    expect(slowSandboxWarning()).toMatch(/22\.8/);
  });

  it('has no access to Node globals', () => {
    expect(errorOf('process.exit(1)')).toMatch(/process is not defined/);
    expect(errorOf('require("fs")')).toMatch(/require is not defined/);
  });

  it('warns about a dark pattern', () => {
    expect(tryOut('wall.clear()')).toMatchObject({ ok: true, warnings: [expect.stringMatching(/No zone/)] });
  });

  it('says how far a snapshot could be simulated', () => {
    const custom = (code: string): Playback => ({ ...state.nowPlaying, source: { kind: 'custom', pattern: pattern(code), params: {} } });
    const quick = custom('wall.clear(); wall.set(0, "red")');
    expect(takeSnapshot(quick, 5).stoppedBy).toBeUndefined();
    expect(takeSnapshot(quick, 500)).toMatchObject({ time: expect.closeTo(60), stoppedBy: 'cap' });
    const slow = takeSnapshot(custom('let x = 0; for (let i = 0; i < 5e6; i++) x += Math.sin(i); wall.fill("red")'), 60);
    expect(slow.stoppedBy).toBe('budget');
    expect(slow.time).toBeLessThan(60);
  }, 15_000);

  it('takes snapshots of any source at a given time', () => {
    const playing = (source: Playback['source']) => ({ ...state.nowPlaying, source });
    const frames = [[], [{ panel: '1', color: 'red' }], [{ panel: '1', color: 'red' }, { panel: '2', color: 'red' }]];
    const at = (t: number, loop: boolean) => takeSnapshot(playing({ kind: 'frames', frames, fps: 1, loop }), t).litCount;
    expect([at(0, true), at(1.5, true), at(2.5, true), at(3.5, true), at(100, false)]).toEqual([0, 1, 2, 0, 2]);
    const custom = playing({ kind: 'custom', pattern: pattern('wall.clear(); for (let i = 0; i < t; i++) wall.set(i, "red")'), params: {} });
    expect(takeSnapshot({ ...custom, options: { ...custom.options, speed: 0, brightness: 0 } }, 3)).toMatchObject({ time: expect.closeTo(3), litCount: 3 });
  });
});

describe('MCP tools', () => {
  it('offers all tools and the wall API', async () => {
    const client = await connectInMemory();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'clear', 'create_pattern', 'delete_layout', 'delete_pattern', 'edit_layout', 'get_layout', 'get_snapshot', 'get_viewer_url',
      'list_layouts', 'list_patterns', 'play_pattern', 'set_layout', 'set_options', 'set_panels', 'show_frames',
    ]);
    expect(client.getInstructions()).toContain('WALL METHODS');
    expect((await call(client, 'get_viewer_url')).text).toContain('http://viewer/');
  });

  it('plays patterns and validates params', async () => {
    const client = await connectInMemory();
    const { patterns } = JSON.parse((await call(client, 'list_patterns')).text);
    expect(patterns).toHaveLength(20);
    const { revision } = state.nowPlaying;
    expect((await call(client, 'play_pattern', { id: 'rain', params: { color: 'red' } })).isError).toBe(false);
    expect(state.nowPlaying).toMatchObject({
      revision: revision + 1,
      source: { kind: 'builtin', patternId: 'rain', params: { color: 'red' } },
    });
    for (const args of [{ id: 'nope' }, { id: 'rain', params: { nope: 1 } }, { id: 'rain', params: { color: 'reddish' } }]) {
      expect((await call(client, 'play_pattern', args)).isError).toBe(true);
    }
    expect(state.nowPlaying.revision).toBe(revision + 1);
  });

  it('changes options and params without restarting', async () => {
    const client = await connectInMemory();
    await call(client, 'play_pattern', { id: 'comet', params: { count: 5 } });
    const { revision } = state.nowPlaying;
    await call(client, 'set_options', { speed: 2, color: 'red', params: { tail: 2 } });
    expect(state.nowPlaying).toMatchObject({
      revision,
      options: { speed: 2, color: '#ff0000', brightness: 1 },
      source: { params: { count: 5, tail: 2 } },
    });
    await call(client, 'set_options', { color: null });
    expect(state.nowPlaying.options.color).toBeNull();
    expect((await call(client, 'set_options', { speed: 99 })).isError).toBe(true);
    expect((await call(client, 'set_options', { color: 'nope' })).isError).toBe(true);
  });

  it('changes either all options and params or none', async () => {
    const client = await connectInMemory();
    await call(client, 'play_pattern', { id: 'comet' });
    const before = state.nowPlaying;
    let broadcasts = 0;
    state.on('state', () => broadcasts++);
    for (const args of [
      { speed: 2, color: 'nope', params: { tail: 2 } },
      { speed: 2, params: { tail: 'nope' } },
    ]) {
      expect((await call(client, 'set_options', args)).isError).toBe(true);
    }
    expect(state.nowPlaying).toBe(before);
    expect(broadcasts).toBe(0);
    expect((await call(client, 'set_options', { speed: 2, params: { tail: 2 } })).isError).toBe(false);
    expect(broadcasts).toBe(1);
  });

  it('creates, saves, replays and deletes a pattern', async () => {
    const client = await connectInMemory();
    const args = {
      name: 'Dot',
      code: 'wall.clear(); wall.set(params.pos, "red")',
      params: { pos: { type: 'number', default: 3, min: 0, max: 7, description: 'x' } },
    };
    const unsaved = await call(client, 'create_pattern', args);
    expect(unsaved).toMatchObject({ isError: false, text: expect.stringMatching(/not saved[^]*Lit: 1 of 41 zones/) });
    expect(unsaved.text.length).toBeLessThan(4000);
    expect(state.nowPlaying.source).toMatchObject({ kind: 'custom', pattern: { id: 'dot' }, params: {} });
    expect(state.patterns).toHaveLength(20);

    await call(client, 'create_pattern', { ...args, save: true });
    expect(state.patterns.at(-1)).toMatchObject({ id: 'dot', builtin: false });
    expect(JSON.parse(readFileSync(join(dataDir, 'patterns/dot.json'), 'utf8')).code).toBe(args.code);
    expect((await call(client, 'play_pattern', { id: 'dot', params: { pos: 9 } })).isError).toBe(true);
    expect((await call(client, 'play_pattern', { id: 'dot', params: { pos: 5 } })).isError).toBe(false);
    expect((await call(client, 'delete_pattern', { id: 'dot' })).isError).toBe(false);
    expect((await call(client, 'delete_pattern', { id: 'dot' })).isError).toBe(true);
    expect((await call(client, 'delete_pattern', { id: 'rain' })).isError).toBe(true);
  });

  it('rejects broken patterns and leaves the wall alone', async () => {
    const client = await connectInMemory();
    const before = state.nowPlaying;
    const create = (extra: object) => call(client, 'create_pattern', { name: 'Bad', code: 'wall.clear()', save: true, ...extra });
    expect(await create({ code: 'wall.clear(' })).toMatchObject({ isError: true, text: expect.stringMatching(/Syntax error/) });
    expect(await create({ code: 'for (;;) {}' })).toMatchObject({ isError: true, text: expect.stringMatching(/endless loop/) });
    expect((await create({ params: { a: { type: 'number', default: 9, min: 0, max: 1 } } })).text).toMatch(/default/);
    expect((await create({ params: { 'a-b': { type: 'boolean', default: true } } })).text).toMatch(/Invalid param name/);
    expect(state.nowPlaying).toBe(before);
    expect(state.patterns).toHaveLength(20);
  }, 15_000);

  it('shows frames and drawings', async () => {
    const client = await connectInMemory();
    state.useLayout('mixed');
    await call(client, 'show_frames', { frames: [[{ panel: '1', color: 'red' }], []], fps: 2 });
    expect(state.nowPlaying.source).toMatchObject({ kind: 'frames', fps: 2, loop: true });
    const bad = await call(client, 'show_frames', { frames: [[], [{ panel: '99', color: 'red' }]] });
    expect(bad).toMatchObject({ isError: true, text: expect.stringMatching(/frames\[1\]\[0\]: there is no panel "99"/) });

    await call(client, 'set_panels', { panels: [{ panel: '2', color: 'red' }, { panel: 1, zone: 3, color: 'red' }] });
    await call(client, 'set_panels', { panels: [{ panel: '2', color: 'blue' }, { panel: '3', color: [0, 255, 0] }], keep: true });
    expect(state.nowPlaying.source).toEqual({
      kind: 'panels',
      panels: [{ panel: '1', zone: 3, color: 'red' }, { panel: '2', color: 'blue' }, { panel: '3', color: [0, 255, 0] }],
    });
    const snapshot = (await call(client, 'get_snapshot')).text;
    expect(snapshot).toContain('Lit: 3 of');
    expect(snapshot).toMatch(/2: #0000ff, 3: #00ff00/);
    // The whole panel replaces its zones, and a later zone is drawn over it.
    await call(client, 'set_panels', { panels: [{ panel: '1', color: 'white' }, { panel: '1', zone: 0, color: 'black' }], keep: true });
    expect((await call(client, 'get_snapshot')).text).toMatch(/1: #000000 #ffe2c4 #ffe2c4/);
    await call(client, 'clear');
    expect((await call(client, 'get_snapshot')).text).toContain('Lit: 0 of');
  });

  it('describes colours in the schema and reports only the first wrong ones', async () => {
    const client = await connectInMemory();
    const { tools } = await client.listTools();
    const { panels } = tools.find((t) => t.name === 'set_panels')!.inputSchema.properties as any;
    expect(panels).toMatchObject({ type: 'array', maxItems: 1200, items: { type: 'object', properties: { panel: {}, color: {} }, required: ['panel', 'color'] } });
    const { source } = state.nowPlaying;
    const bad = await call(client, 'set_panels', { panels: Array(1000).fill({ panel: '1', zone: 1, color: 'red' }) });
    expect(bad).toMatchObject({ isError: true, text: expect.stringContaining('panels[0]: panel "1" has only zone 0') });
    expect(bad.text.split('\n')).toHaveLength(5);
    expect((await call(client, 'set_panels', { panels: [['1', 'red'], null] })).text).toMatch(/must be an object/);
    const frame = Array(1200).fill({ panel: '1', color: 'red' });
    expect((await call(client, 'show_frames', { frames: Array(90).fill(frame) })).text).toMatch(/Too many colours: 108000.*create_pattern/);
    expect(state.nowPlaying.source).toBe(source);
  });
});

describe('MCP layout tools', () => {
  const panels = () => state.nowPlaying.layout.panels;
  const ids = () => panels().map((p) => p.id);

  it('uses presets, with params', async () => {
    const client = await connectInMemory();
    await call(client, 'play_pattern', { id: 'fire', params: { height: 1 } });
    const { revision, source } = state.nowPlaying;
    expect(await call(client, 'set_layout', { id: 'grid', params: { columns: 3, rows: 2 } })).toMatchObject({ isError: false, text: expect.stringMatching(/6 panels: 6 square/) });
    expect(state.nowPlaying).toMatchObject({ revision: revision + 1, source, layout: { id: 'grid', params: { columns: 3, rows: 2 } } });
    for (const args of [{}, { id: 'nope' }, { id: 'grid', params: { columns: 99 } }, { id: 'grid', panels: [{ shape: 'line' }] }]) {
      expect((await call(client, 'set_layout', args)).isError, JSON.stringify(args)).toBe(true);
    }
    expect(panels()).toHaveLength(6);
  });

  it('builds a wall from attached panels', async () => {
    const client = await connectInMemory();
    const result = await call(client, 'set_layout', {
      name: 'Tower',
      panels: [
        { shape: 'hexagon' },
        { shape: 'hexagon', attachTo: 1, port: 1 },
        { id: 'top', shape: 'line', attachTo: '2', port: 1 },
        { shape: 'line', attachTo: 'top', port: 0, turn: 60 },
      ],
    });
    expect(result.isError).toBe(false);
    expect(ids()).toEqual(['1', '2', 'top', '3']);
    expect(panels()[1]).toMatchObject({ x: 0, y: expect.closeTo(199.19, 1), rotation: 0 });
    expect(state.nowPlaying.layout).toMatchObject({ id: 'unsaved', name: 'Tower' });
    const { text } = await call(client, 'get_layout');
    expect(text).toMatch(/^2: hexagon x=0 y=199 rotation=0 \| neighbours 1,top \| free ports 0:30° 2:150° 3:210° 5:330°$/m);
    expect(text).toMatch(/^top: line .* neighbours 2,3 \| free ports none$/m);
    // The next panel goes to port 0 of a bar, wherever that points.
    expect(await call(client, 'edit_layout', { add: [{ id: 'l', shape: 'line', attachTo: '1', port: 3 }, { shape: 'square', attachTo: 'l', port: 0 }] })).toMatchObject({ isError: false });
  });

  it('edits all or nothing', async () => {
    const client = await connectInMemory();
    await call(client, 'set_layout', { id: 'grid', params: { columns: 2, rows: 1 } });
    const before = state.nowPlaying;
    for (const [args, message] of [
      [{ remove: ['9'] }, /no panel "9"/],
      [{ remove: ['1', '2'] }, /1 to 200 panels, not 0/],
      [{ remove: ['1'], add: [{ shape: 'square', attachTo: '1', port: 0 }] }, /no panel "1"/],
      [{ add: [{ shape: 'square', attachTo: '1', port: 0 }] }, /overlap/],
      [{ add: [{ shape: 'square' }] }, /either x and y/],
      [{ add: [{ shape: 'square', attachTo: '1' }] }, /needs a port/],
      [{ add: [{ shape: 'square', attachTo: '1', port: 7 }] }, /ports 0-3, not 7/],
      [{ add: [{ shape: 'square', attachTo: '1', port: 1, turn: 60 }] }, /end of a line/],
      [{ add: [{ shape: 'square', attachTo: '1', port: 1, x: 5 }] }, /not both/],
      [{ add: [{ id: '1', shape: 'square', x: 900, y: 0 }] }, /Two panels have the id/],
      [{ add: [{ id: 'a b', shape: 'square', x: 900, y: 0 }] }, /Invalid panel id/],
      [{ move: [{ id: '1', x: 1e9 }] }, /from -20000/],
      [{ add: [{ shape: 'circle', x: 900, y: 0 }] }, /./],
      [{}, /at least one/],
    ] as const) {
      expect(await call(client, 'edit_layout', args), JSON.stringify(args)).toMatchObject({ isError: true, text: expect.stringMatching(message) });
    }
    expect(state.nowPlaying).toBe(before);
    await call(client, 'edit_layout', { remove: ['1'], move: [{ id: '2', rotation: 45 }], add: [{ shape: 'light-panel', attachTo: '2', port: 1 }] });
    expect(panels().map((p) => [p.id, p.shape])).toEqual([['2', 'square'], ['1', 'light-panel']]);
    expect(panels()[0].rotation).toBe(45);
    expect(validatePanels(panels())).toEqual([]);
    expect(state.nowPlaying.layout.name).toBe('Canvas grid (edited)');
    await call(client, 'edit_layout', { move: [{ id: '2', rotation: 0 }] });
    expect(state.nowPlaying.layout.name).toBe('Canvas grid (edited)');
  });

  it('saves, lists, restores and deletes layouts', async () => {
    const client = await connectInMemory();
    await call(client, 'edit_layout', { remove: ['1'], save_as: 'My wall' });
    const saved = panels();
    expect(state.nowPlaying.layout).toMatchObject({ id: 'my-wall', name: 'My wall' });
    expect(createState().nowPlaying.layout).toEqual(state.nowPlaying.layout);
    await call(client, 'set_layout', { id: 'star' });
    const { layouts, current } = JSON.parse((await call(client, 'list_layouts')).text);
    expect(current).toBe('star');
    expect(layouts.map((l: { id: string }) => l.id)).toEqual([...LAYOUT_PRESETS.map((p) => p.id), 'my-wall']);
    await call(client, 'set_layout', { id: 'my-wall' });
    expect(panels()).toEqual(saved);
    const { revision } = state.nowPlaying;
    expect((await call(client, 'delete_layout', { id: 'my-wall' })).isError).toBe(false);
    // The panels stay up, and the animation goes on.
    expect(state.nowPlaying).toMatchObject({ revision, layout: { id: 'unsaved', name: 'My wall', panels: saved } });
    expect((await call(client, 'delete_layout', { id: 'my-wall' })).isError).toBe(true);
    expect((await call(client, 'delete_layout', { id: 'star' })).isError).toBe(true);
  });

  it('restarts the animation without touching shuffle or its countdown', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    cleanups.push(() => vi.useRealTimers());
    state.setOptions({ shuffle: true });
    vi.advanceTimersByTime(10_000);
    state.useLayout('star');
    expect(state.patternTime).toBe(0);
    expect(state.nowPlaying.options.shuffle).toBe(true);
    expect(state.shuffleInMs).toBe(20_000);
  });
});

describe('shuffle', () => {
  const SECONDS = DEFAULT_OPTIONS.shuffleSeconds;
  const playing = () => (state.nowPlaying.source.kind === 'builtin' ? state.nowPlaying.source.patternId : state.nowPlaying.source.kind);
  const wait = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);
  /** Runs for the given time and returns how often another pattern started. */
  const changesIn = (seconds: number) => {
    const { revision } = state.nowPlaying;
    wait(seconds);
    return state.nowPlaying.revision - revision;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    state = createState();
    state.startShuffle();
  });
  afterEach(() => {
    state.stopShuffle();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('is on by default and cycles through the built-ins only, never the same twice in a row', () => {
    state.savePattern(pattern('wall.clear()', { id: 'mine' }));
    state.setOptions({ speed: 2, color: 'red' });
    const { options } = state.nowPlaying;
    const seen = new Set<string>();
    let last = playing();
    for (let i = 0; i < 400; i++) {
      wait(SECONDS);
      const { source } = state.nowPlaying;
      expect(source).toMatchObject({ kind: 'builtin', params: {} });
      expect(playing()).not.toBe(last);
      seen.add((last = playing()));
    }
    expect([...seen].sort()).toEqual(BUILTIN_PATTERNS.map((p) => p.id).sort());
    expect(state.nowPlaying.options).toEqual(options);
  });

  it('covers the first and last pattern at the ends of the random range', () => {
    state.play('rain');
    vi.spyOn(Math, 'random').mockReturnValue(0);
    wait(SECONDS);
    expect(playing()).toBe(BUILTIN_PATTERNS[0].id);
    wait(SECONDS);
    expect(playing()).toBe(BUILTIN_PATTERNS[1].id);
    vi.spyOn(Math, 'random').mockReturnValue(1 - 2 ** -53);
    wait(SECONDS);
    expect(playing()).toBe(BUILTIN_PATTERNS.at(-1)!.id);
  });

  it('restarts the countdown when a viewer plays something, and stays on', () => {
    wait(SECONDS - 1);
    state.play('heartbeat');
    expect(state.nowPlaying.options.shuffle).toBe(true);
    expect(changesIn(SECONDS - 0.1)).toBe(0);
    expect(playing()).toBe('heartbeat');
    expect(changesIn(0.1)).toBe(1);
  });

  it('restarts the countdown when shuffleSeconds changes or shuffle is switched on, not for other options', () => {
    wait(20);
    state.setOptions({ shuffleSeconds: 10 });
    expect(state.shuffleInMs).toBe(10_000);
    expect(changesIn(9.9)).toBe(0);
    expect(changesIn(0.1)).toBe(1);

    wait(5);
    state.setOptions({ shuffle: true, shuffleSeconds: 10, brightness: 0.5, speed: 3 });
    state.setParams({});
    expect(state.shuffleInMs).toBe(5000);
    expect(changesIn(5)).toBe(1);

    state.setOptions({ shuffle: false });
    expect(state.shuffleInMs).toBeNull();
    expect(changesIn(1000)).toBe(0);
    state.setOptions({ shuffle: true });
    expect(changesIn(9.9)).toBe(0);
    expect(changesIn(0.1)).toBe(1);
  });

  it('pauses the countdown while the speed is 0', () => {
    wait(20);
    state.setOptions({ speed: 0 });
    expect(changesIn(1000)).toBe(0);
    expect(state.shuffleInMs).toBe(10_000);
    state.setOptions({ speed: 1 });
    expect(changesIn(9.9)).toBe(0);
    expect(changesIn(0.1)).toBe(1);
  });

  it('validates its options together with the others', () => {
    const before = state.nowPlaying;
    for (const shuffleSeconds of [LIMITS.minShuffleSeconds - 1, LIMITS.maxShuffleSeconds + 1, NaN]) {
      expect(() => state.setOptions({ speed: 2, shuffle: false, shuffleSeconds })).toThrow(/shuffleSeconds must be from 5 to 600/);
    }
    expect(state.nowPlaying).toBe(before);
  });

  const layoutId = () => state.nowPlaying.layout.id;
  const saveTwoOfEach = () => {
    for (const id of ['mine', 'other']) state.savePattern(pattern('wall.clear()', { id }));
    for (const name of ['One', 'Two']) {
      state.useLayout('star');
      state.saveLayout(name);
    }
  };
  const PATTERNS = { presets: BUILTIN_PATTERNS.map((p) => p.id), saved: ['mine', 'other'] };
  const LAYOUTS = { presets: LAYOUT_PRESETS.map((l) => l.id), saved: ['one', 'two'] };

  it.each(['patterns', 'layouts', 'both'] as const)('changes %s, from the presets, the saved ones or both', (shuffleWhat) => {
    saveTwoOfEach();
    for (const shuffleFrom of ['presets', 'saved', 'both'] as const) {
      state.play('rain');
      state.useLayout('star');
      state.setOptions({ shuffleWhat, shuffleFrom });
      const current = () => {
        const { source } = state.nowPlaying;
        return [source.kind === 'custom' ? source.pattern.id : playing(), layoutId()];
      };
      const seen = [new Set<string>(), new Set<string>()];
      let last = current();
      for (let i = 0; i < 400; i++) {
        // Both change in one step.
        expect(changesIn(SECONDS)).toBe(1);
        const now = current();
        [shuffleWhat !== 'layouts', shuffleWhat !== 'patterns'].forEach((changes, k) => {
          expect(now[k] !== last[k]).toBe(changes);
          seen[k].add(now[k]);
        });
        last = now;
      }
      const pool = (all: typeof PATTERNS) => (shuffleFrom === 'both' ? [...all.presets, ...all.saved] : [...all[shuffleFrom]]).sort();
      expect([...seen[0]].sort()).toEqual(shuffleWhat === 'layouts' ? ['rain'] : pool(PATTERNS));
      expect([...seen[1]].sort()).toEqual(shuffleWhat === 'patterns' ? ['star'] : pool(LAYOUTS));
    }
  });

  it('goes on counting when there is nothing else to choose, and picks up what is saved later', () => {
    state.play('rain');
    state.setOptions({ shuffleWhat: 'both', shuffleFrom: 'saved' });
    expect(changesIn(SECONDS * 3)).toBe(0);
    expect(state.shuffleInMs).toBe(SECONDS * 1000);
    state.savePattern(pattern('wall.clear()', { id: 'mine' }));
    expect(changesIn(SECONDS)).toBe(1);
    expect(state.nowPlaying.source).toMatchObject({ kind: 'custom', pattern: { id: 'mine' } });
    expect(changesIn(SECONDS * 3)).toBe(0);
  });

  it('never replaces a layout that is not saved', () => {
    state.useLayout('star');
    state.setPanels(state.nowPlaying.layout.panels.slice(1));
    const { layout } = state.nowPlaying;
    state.setOptions({ shuffleWhat: 'layouts', shuffleFrom: 'both' });
    expect(changesIn(SECONDS * 5)).toBe(0);
    state.setOptions({ shuffleWhat: 'both' });
    expect(changesIn(SECONDS * 5)).toBe(5);
    expect(state.nowPlaying.layout).toBe(layout);
    state.saveLayout('Kept');
    wait(SECONDS);
    expect(layoutId()).not.toBe('kept');
  });

  it('gives a layout chosen in a viewer the full time if it changes layouts', () => {
    state.setOptions({ shuffleWhat: 'layouts' });
    wait(20);
    state.useLayout('star');
    expect(state.shuffleInMs).toBe(SECONDS * 1000);
    expect(state.nowPlaying.options.shuffle).toBe(true);
  });

  it('is switched off by a layout set through MCP only if it changes layouts', async () => {
    const client = await connectInMemory();
    for (const [name, args] of [
      ['set_layout', { id: 'star' }],
      ['set_layout', { panels: [{ shape: 'square', x: 0, y: 0, rotation: 0 }] }],
      ['edit_layout', { add: [{ shape: 'square', x: 1000, y: 0, rotation: 0 }] }],
    ] as const) {
      state.setOptions({ shuffle: true, shuffleWhat: 'patterns' });
      expect((await call(client, name, args)).text).not.toContain('Shuffle');
      expect(state.nowPlaying.options.shuffle).toBe(true);
      if (name === 'edit_layout') state.useLayout('star');
      state.setOptions({ shuffleWhat: 'both' });
      expect((await call(client, name, args)).text).toContain('Shuffle was on and is now off');
      expect(state.nowPlaying.options.shuffle).toBe(false);
    }
    // Saving alone changes nothing on the wall.
    state.setOptions({ shuffle: true });
    expect((await call(client, 'edit_layout', { save_as: 'Mine' })).text).not.toContain('Shuffle');
    expect((await call(client, 'set_options', { shuffleWhat: 'layouts', shuffleFrom: 'both' })).isError).toBe(false);
    expect((await call(client, 'get_snapshot')).text).toContain('Shuffle: next layout in ');
    expect((await call(client, 'set_options', { shuffleWhat: 'all' })).isError).toBe(true);
  });

  it('is switched off by whatever the MCP tools show, in one broadcast, and says so once', async () => {
    const client = await connectInMemory();
    const requests: [string, object][] = [
      ['play_pattern', { id: 'rain' }],
      ['create_pattern', { name: 'X', code: 'wall.fill("red")' }],
      ['show_frames', { frames: [[]] }],
      ['set_panels', { panels: [] }],
      ['clear', {}],
    ];
    for (const [name, args] of requests) {
      state.setOptions({ shuffle: true });
      let broadcasts = 0;
      const count = () => broadcasts++;
      state.on('state', count);
      expect((await call(client, name, { ...args })).text, name).toContain('Shuffle was on and is now off; turn it back on with set_options');
      state.off('state', count);
      expect(broadcasts, name).toBe(1);
      expect(state.nowPlaying.options.shuffle, name).toBe(false);
      expect((await call(client, name, { ...args })).text, name).not.toContain('Shuffle');
      expect(changesIn(1000), name).toBe(0);
    }
  });

  it('stays on when a tool call fails', async () => {
    const client = await connectInMemory();
    for (const [name, args] of [
      ['play_pattern', { id: 'nope' }],
      ['create_pattern', { name: 'X', code: '(' }],
      ['set_panels', { panels: [{}] }],
    ] as const) {
      expect((await call(client, name, args)).isError).toBe(true);
    }
    expect(state.nowPlaying.options.shuffle).toBe(true);
  });

  it('is controlled by set_options and reported by get_snapshot', async () => {
    const client = await connectInMemory();
    await call(client, 'set_options', { shuffle: false });
    expect((await call(client, 'get_snapshot')).text).not.toContain('next pattern');
    expect((await call(client, 'set_options', { shuffle: true, shuffleSeconds: 60 })).text).toContain('"shuffle":true,"shuffleSeconds":60');
    wait(10);
    expect((await call(client, 'get_snapshot')).text).toMatch(/"shuffleSeconds":60[^]*next pattern in 50s\n/);
    await call(client, 'set_options', { speed: 0 });
    expect((await call(client, 'get_snapshot')).text).toContain('next pattern in 50s of playing (paused)');
    expect((await call(client, 'set_options', { shuffleSeconds: 1 })).isError).toBe(true);
    expect((await call(client, 'set_options', { shuffleSeconds: 601 })).isError).toBe(true);
  });

  it('runs only while the server does and follows viewer messages', async () => {
    state.stopShuffle();
    expect(changesIn(1000)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    vi.useRealTimers();
    state = createState();
    const server = await startServer(config(), state);
    const timer = (state as unknown as { shuffleTimer: NodeJS.Timeout & { _destroyed: boolean } });
    expect(timer.shuffleTimer.hasRef()).toBe(false);
    const viewer = await openViewer(`${server.url}/ws`);
    viewer.send({ type: 'setOptions', options: { shuffleSeconds: 5, shuffle: true, shuffleWhat: 'both', shuffleFrom: 'saved' } });
    await viewer.waitFor('state', (m) => m.state.options.shuffleSeconds === 5 && m.state.options.shuffleWhat === 'both' && m.state.options.shuffleFrom === 'saved');
    viewer.send({ type: 'play', patternId: 'aurora' });
    await viewer.waitFor('state', (m) => m.state.revision === 2 && m.state.options.shuffle);
    viewer.send({ type: 'clear' });
    await viewer.waitFor('state', (m) => m.state.source.kind === 'panels' && !m.state.options.shuffle);
    state.setOptions({ shuffle: true });
    await server.close();
    expect(timer.shuffleTimer._destroyed).toBe(true);
  });
});

describe('shuffle countdown for viewers', () => {
  const countdownOf = (viewer: Awaited<ReturnType<typeof openViewer>>) =>
    viewer.messages.flatMap((m) => (m.type === 'state' ? [m.state.shuffleInMs] : [])).at(-1);

  /** The polling of waitFor moves the faked clock a little. */
  const expectAbout = (value: number | null | undefined, ms: number) => expect(Math.abs(value! - ms), `${value}`).toBeLessThan(1000);

  it('is right for a viewer that connects after option changes and a pause', async () => {
    const { url } = await start();
    const join = async () => {
      const viewer = await openViewer(`${url}/ws`);
      await viewer.waitFor('state');
      return viewer;
    };
    expect(countdownOf(await join())).toBeNull();

    // Only the clock is faked, so that the connections work as usual.
    vi.useFakeTimers({ toFake: ['Date'] });
    cleanups.push(() => vi.useRealTimers());
    const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const early = await join();
    pass(100_000);
    state.setOptions({ shuffle: true, shuffleSeconds: 60 });
    pass(20_000);
    state.setOptions({ brightness: 0.5 });
    await early.waitFor('state', (m) => m.state.options.brightness === 0.5);
    expectAbout(countdownOf(early), 40_000);
    pass(5000);
    expectAbout(countdownOf(await join()), 35_000);

    state.setOptions({ speed: 0 });
    pass(500_000);
    expectAbout(countdownOf(await join()), 35_000);
    state.setOptions({ speed: 1 });
    pass(15_000);
    expectAbout(countdownOf(await join()), 20_000);
  });

  it('is measured when a delayed state is sent, not when the option changed', async () => {
    const { url } = await start();
    state.setOptions({ shuffle: true, shuffleSeconds: 60 });
    const viewer = await openViewer(`${url}/ws`);
    const panels = Array.from({ length: 10_000 }, (_, i) => ({ panel: String(i % 41), color: '#ff0000' }));
    state.playSource({ kind: 'panels', panels });
    state.setOptions({ brightness: 0.5 });
    await viewer.waitFor('state', (m) => m.state.options.brightness === 0.5);
    // Sent about 300 ms after the change.
    expect(countdownOf(viewer)).toBeLessThan(59_800);
    expect(countdownOf(viewer)).toBeGreaterThan(55_000);
  });
});

describe('HTTP server', () => {
  it('identifies itself and serves only viewer files', async () => {
    const webDir = join(dataDir, 'web');
    mkdirSync(join(webDir, 'assets'), { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<p>viewer</p>');
    writeFileSync(join(webDir, 'assets/a.js'), '1');
    writeFileSync(join(dataDir, 'secret.txt'), 'secret');
    const { url } = await start({ webDir });
    expect(JSON.parse((await request(`${url}/api/health`)).body)).toEqual({ name: 'glowtiles', version: expect.any(String) });

    const page = await request(`${url}/?token=ignored`);
    expect(page).toMatchObject({ status: 200, body: '<p>viewer</p>' });
    expect(page.headers['content-security-policy']).toMatch(/'unsafe-eval'.*ws:\/\/127/);
    expect((await request(`${url}/assets/a.js`)).headers['content-type']).toMatch(/javascript/);
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/../../secret.txt', '/nope', '/assets']) {
      const { hostname, port } = new URL(url);
      const res = await request(url, { hostname, port, path });
      expect(res.status, path).toBe(404);
    }
    expect((await request(`${url}/%`)).status).toBe(400);
  });

  it('explains that the viewer is not built', async () => {
    const { url } = await start({ webDir: join(dataDir, 'missing') });
    expect(await request(url)).toMatchObject({ status: 503, body: expect.stringContaining('npm run build') });
  });

  it('serves several MCP clients that share one wall with the viewers', async () => {
    const { url } = await start();
    const viewer = await openViewer(`${url}/ws`);
    await viewer.waitFor('state');
    expect(viewer.messages.map((m) => m.type)).toEqual(['patterns', 'layouts', 'state']);

    const [a, b] = await Promise.all([connectHttp(url), connectHttp(url)]);
    await call(a, 'play_pattern', { id: 'heartbeat' });
    await viewer.waitFor('state', (m) => m.state.source.kind === 'builtin' && m.state.source.patternId === 'heartbeat');
    expect((await call(b, 'get_snapshot')).text).toMatch(/"heartbeat"[^]*Viewers connected: 1/);

    await call(b, 'create_pattern', { name: 'Red', code: 'wall.fill("red")', save: true });
    await viewer.waitFor('patterns', (m) => m.patterns.some((p) => p.id === 'red'));
    await a.close();
    expect((await call(b, 'clear')).isError).toBe(false);
  });

  it('handles viewer messages', async () => {
    const { url } = await start();
    const viewer = await openViewer(`${url}/ws`);
    viewer.send({ type: 'play', patternId: 'rain' });
    viewer.send({ type: 'setParams', params: { color: 'green' } });
    viewer.send({ type: 'setOptions', options: { speed: 0.5 } });
    await viewer.waitFor('state', (m) => m.state.options.speed === 0.5);
    expect(state.nowPlaying.source).toMatchObject({ patternId: 'rain', params: { color: 'green' } });

    viewer.send({ type: 'play', patternId: 'nope' });
    await viewer.waitFor('error', (m) => m.message.includes('nope'));
    viewer.sendRaw('{');
    viewer.sendRaw('{"type":"setOptions","options":{"speed":"fast"}}');
    await viewer.waitFor('error', (m) => m.message.startsWith('Invalid message'));

    const { revision } = state.nowPlaying;
    viewer.send({ type: 'patternError', revision: revision - 1, error: { kind: 'runtime', message: 'old' } });
    viewer.send({ type: 'patternError', revision, error: { kind: 'runtime', message: 'boom' } });
    viewer.send({ type: 'clear' });
    await viewer.waitFor('state', (m) => m.state.source.kind === 'panels');
    expect(state.viewerError).toBeNull();
    viewer.send({ type: 'patternError', revision: revision + 1, error: { kind: 'runtime', message: 'boom' } });
    await expect.poll(() => state.viewerError?.message).toBe('boom');
  });

  it('lets viewers change and save the layout', async () => {
    const { url } = await start();
    const [a, b] = await Promise.all([openViewer(`${url}/ws`), openViewer(`${url}/ws`)]);
    a.send({ type: 'useLayout', layoutId: 'grid', params: { columns: 2, rows: 2 } });
    await b.waitFor('state', (m) => m.state.layout.id === 'grid' && m.state.layout.panels.length === 4);
    const panels = buildPreset(getLayoutPreset('grid')!, { columns: 2, rows: 2 }).panels.slice(1);
    a.send({ type: 'setPanels', panels });
    await b.waitFor('state', (m) => m.state.layout.id === 'unsaved' && m.state.layout.panels.length === 3);
    a.send({ type: 'saveLayout', name: 'Three' });
    await b.waitFor('layouts', (m) => m.layouts.some((l) => l.id === 'three' && !l.preset));
    a.send({ type: 'setPanels', panels: [panels[0], { ...panels[0], id: 'x' }] });
    await a.waitFor('error', (m) => /overlap/.test(m.message));
    expect(state.nowPlaying.layout.panels).toEqual(panels);
    a.send({ type: 'deleteLayout', layoutId: 'three' });
    await b.waitFor('state', (m) => m.state.layout.id === 'unsaved' && m.state.layout.name === 'Three');
  });

  it('does not resend a large drawing for every option change', async () => {
    const { url } = await start();
    const viewer = await openViewer(`${url}/ws`);
    await viewer.waitFor('state');
    const panels = Array.from({ length: 10_000 }, (_, i) => ({ panel: String(i % 41), color: '#ff0000' }));
    state.playSource({ kind: 'panels', panels });
    for (let i = 0; i <= 50; i++) state.setOptions({ brightness: i / 100 });
    await viewer.waitFor('state', (m) => m.state.options.brightness === 0.5);
    const states = () => viewer.messages.filter((m) => m.type === 'state');
    expect(states()).toHaveLength(3);
    expect(states().at(-1)).toEqual({ type: 'state', state: { ...state.nowPlaying, shuffleInMs: null } });
    // Another playback never waits.
    state.playSource({ kind: 'panels', panels });
    state.setOptions({ brightness: 1 });
    state.play('rain');
    state.setOptions({ speed: 2 });
    await viewer.waitFor('state', (m) => m.state.options.speed === 2);
    expect(states()).toHaveLength(6);
  });

  it('rejects foreign hosts and origins', async () => {
    const { url, port } = await start();
    const init = (headers: http.OutgoingHttpHeaders) =>
      request(`${url}/mcp`, { method: 'POST', headers: { ...MCP_HEADERS, ...headers } }, INITIALIZE).then((r) => r.status);
    expect(await init({})).toBe(200);
    expect(await init({ host: `localhost:${port}`, origin: `http://localhost:${port}` })).toBe(200);
    expect(await init({ host: `evil.example:${port}` })).toBe(403);
    expect(await init({ origin: 'https://evil.example' })).toBe(403);
    expect(await init({ origin: 'http://127.0.0.1:1' })).toBe(403);
    expect(await init({ origin: 'null' })).toBe(403);
    expect(await connectionError(`${url}/ws`, { headers: { host: 'evil.example' } })).toMatch(/403/);
    expect(await connectionError(`${url}/ws`, { origin: 'https://evil.example' })).toMatch(/403/);
    expect(await connectionError(`${url}/ws`, { origin: url })).toBe('connected');
  });

  it('caps the request size and rejects unknown sessions', async () => {
    const { url } = await start();
    const post = (headers: object, body: string) =>
      request(`${url}/mcp`, { method: 'POST', headers: { ...MCP_HEADERS, ...headers } }, body).then((r) => r.status);
    expect(await post({}, ' '.repeat(9 * 1024 * 1024))).toBe(413);
    expect(await post({ 'mcp-session-id': 'nope' }, INITIALIZE)).toBe(404);
    expect(await post({}, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).toBe(400);
  });

  it('requires the token when one is set', async () => {
    const token = 'secret & more';
    const { url, viewerUrl } = await start({ token });
    const init = (authorization?: string) =>
      request(
        `${url}/mcp`,
        { method: 'POST', headers: { ...MCP_HEADERS, ...(authorization && { authorization }) } },
        INITIALIZE,
      ).then((r) => r.status);
    expect(await init()).toBe(401);
    expect(await init('Bearer wrong')).toBe(401);
    expect(await init(`Bearer ${token}`)).toBe(200);
    expect((await request(`${url}/mcp?token=${encodeURIComponent(token)}`, { method: 'POST', headers: MCP_HEADERS }, INITIALIZE)).status).toBe(401);
    await expect(connectHttp(url)).rejects.toThrow();
    expect((await call(await connectHttp(url, token), 'clear')).isError).toBe(false);

    const auth = (headers: http.OutgoingHttpHeaders) => request(`${url}/api/auth`, { headers }).then((r) => r.status);
    expect(await auth({})).toBe(401);
    expect(await auth({ authorization: 'Bearer wrong' })).toBe(401);
    expect(await auth({ authorization: `Bearer ${token}` })).toBe(204);
    expect(await auth({ authorization: `Bearer ${token}`, host: 'evil.example' })).toBe(403);
    expect(await auth({ authorization: `Bearer ${token}`, origin: 'https://evil.example' })).toBe(403);
    expect((await request(`${url}/api/health`)).status).toBe(200);

    expect(await connectionError(`${url}/ws`)).toMatch(/401/);
    expect(await connectionError(`${url}/ws?token=wrong`)).toMatch(/401/);
    expect(await connectionError(`${url}/ws?token=${encodeURIComponent(token)}`)).toBe('connected');
    expect(await connectionError(`${url}/ws`, { headers: { authorization: `Bearer ${token}` } })).toBe('connected');
    expect(new URL(viewerUrl()).searchParams.get('token')).toBe(token);
  });
});

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function createCert(name: string) {
  const [certFile, keyFile] = [join(tmp, `${name}.pem`), join(tmp, `${name}-key.pem`)];
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', keyFile, '-out', certFile],
    { stdio: 'ignore' },
  );
  return loadConfig({ GLOWTILES_TLS_CERT: certFile, GLOWTILES_TLS_KEY: keyFile }).tls!;
}

describe.skipIf(!hasOpenssl)('HTTPS', () => {
  it('serves MCP and WebSocket over TLS and pins the certificate', async () => {
    const tls = createCert('a');
    const token = 'secret';
    const { url, port } = await start({ tls, token });
    expect(url).toBe(`https://localhost:${port}`);

    const own = config({ tls, token, port });
    expect(await isGlowTilesRunning(own)).toBe(true);
    const client = await connectToRunning(own);
    cleanups.push(() => client.close());
    expect((await call(client, 'play_pattern', { id: 'fire' })).isError).toBe(false);
    expect(state.nowPlaying.source).toMatchObject({ patternId: 'fire' });
    expect(await connectionError(`wss://localhost:${port}/ws?token=secret`, { ca: tls.cert })).toBe('connected');

    expect(await isGlowTilesRunning(config({ tls: createCert('b'), port }))).toBe(false);
    expect(await isGlowTilesRunning(config({ port }))).toBe(false);
  });
});

describe('proxy', () => {
  it('forwards to the running instance and reconnects when it restarts', async () => {
    let server = await startServer(config(), state);
    const running = config({ port: server.port });
    const proxy = createProxyServer(await connectToRunning(running), () => connectToRunning(running));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await proxy.connect(b);
    const client = await connect(a);
    expect(client.getInstructions()).toContain('WALL METHODS');
    expect((await client.listTools()).tools).toHaveLength(15);
    await call(client, 'play_pattern', { id: 'aurora' });
    expect(state.nowPlaying.source).toMatchObject({ patternId: 'aurora' });
    expect((await call(client, 'play_pattern', { id: 'nope' })).isError).toBe(true);
    const huge = await call(client, 'play_pattern', { id: 'x'.repeat(9 * 1024 * 1024) });
    expect(huge).toMatchObject({ isError: true, text: expect.stringMatching(/too large.*create_pattern/) });

    await server.close();
    expect(await call(client, 'clear')).toMatchObject({ isError: true, text: expect.stringMatching(/cannot be reached/) });
    server = await startServer(running, state);
    cleanups.push(() => server.close());
    expect((await call(client, 'clear')).isError).toBe(false);
    expect(state.nowPlaying.source).toEqual({ kind: 'panels', panels: [] });
  });
});

describe('glowtiles command', () => {
  const entry = fileURLToPath(new URL('../src/server/index.ts', import.meta.url));
  const args = ['--import', import.meta.resolve('tsx'), entry];
  const environment = (port: number) => ({
    ...(process.env as Record<string, string>),
    GLOWTILES_NO_OPEN: '1',
    GLOWTILES_DATA_DIR: dataDir,
    GLOWTILES_PORT: String(port),
  });

  async function freePort(): Promise<number> {
    const probe = http.createServer().listen(0, '127.0.0.1');
    await new Promise((done) => probe.once('listening', done));
    const { port } = probe.address() as AddressInfo;
    await new Promise((done) => probe.close(done));
    return port;
  }

  const connectStdio = (port: number) =>
    connect(new StdioClientTransport({ command: process.execPath, args: [...args, '--stdio'], env: environment(port), stderr: 'ignore' }));

  const exited = (child: ChildProcess) =>
    new Promise<{ code: number | null; stderr: string }>((done) => {
      let stderr = '';
      child.stderr!.on('data', (d) => (stderr += d));
      child.on('close', (code) => done({ code, stderr }));
    });

  it('shares one wall between stdio instances and takes over when the first one ends', async () => {
    const port = await freePort();
    const first = await connectStdio(port);
    const second = await connectStdio(port);
    await call(second, 'play_pattern', { id: 'snake' });
    expect((await call(first, 'get_snapshot')).text).toContain('"snake"');
    expect(await isGlowTilesRunning(config({ port }))).toBe(true);

    await first.close();
    await expect.poll(() => isGlowTilesRunning(config({ port })), { timeout: 5000 }).toBe(false);
    expect((await call(second, 'play_pattern', { id: 'rain' })).isError).toBe(false);
    expect(await isGlowTilesRunning(config({ port }))).toBe(true);
  }, 30_000);

  it('survives patterns that leave rejected promises behind', async () => {
    const client = await connectStdio(await freePort());
    await call(client, 'create_pattern', { name: 'Async', code: 'wall.fill("red"); (async () => { throw new Error("x") })()' });
    expect((await call(client, 'get_snapshot')).text).toContain('Lit: 41 of');
  }, 30_000);

  it('exits with a clear error if the port is taken by something else', async () => {
    const other = http.createServer((_req, res) => res.end('hello')).listen(0, '127.0.0.1');
    await new Promise((done) => other.once('listening', done));
    cleanups.push(() => new Promise((done) => (other.close(done), other.closeAllConnections())));
    const { port } = other.address() as AddressInfo;
    const result = await exited(spawn(process.execPath, [...args, '--stdio'], { env: environment(port), stdio: ['pipe', 'ignore', 'pipe'] }));
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/in use by another program/);
  }, 30_000);

  it('refuses to start on a public address without a token', async () => {
    const env = { ...environment(0), GLOWTILES_HOST: '0.0.0.0', GLOWTILES_TOKEN: '' };
    const result = await exited(spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'pipe'] }));
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/Refusing to listen/);
  }, 30_000);
});
