import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import type { Duplex } from 'node:stream';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, NowPlaying, PlaySource, ServerMessage } from '../engine/index.js';
import { assertSafeBinding, isLoopback, localUrl, log, VERSION, type Config } from './config.js';
import { createMcpServer } from './mcp.js';
import { clientMessageSchema, describeIssues } from './schemas.js';
import type { WallState } from './state.js';

/**
 * LIMITS.maxTotalColors take about 4.5 MB as compact JSON, which is what MCP clients send. Kept below the
 * 10 MB that the SDK accepts per message over stdio.
 */
const MAX_MCP_BODY = 8 * 1024 * 1024;
const MAX_WS_MESSAGE = 64 * 1024;
/** Every state message contains the whole source, so beyond this size option changes are sent less often. */
const LARGE_SOURCE = 256 * 1024;
const LARGE_SOURCE_INTERVAL_MS = 300;
/** Clients often disappear without closing their session; beyond this number the oldest unused one goes. */
const MAX_MCP_SESSIONS = 64;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const NOT_BUILT = `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>GlowTiles</title>
<body style="font-family:sans-serif;max-width:40rem;margin:4rem auto">
<h1>The viewer is not built yet</h1>
<p>The GlowTiles server is running. Run <code>npm run build</code> in the project folder, then reload this page.</p>`;

export interface RunningServer {
  port: number;
  /** Base URL without a trailing slash. */
  url: string;
  viewerUrl: () => string;
  viewerCount: () => number;
  close: () => Promise<void>;
}

/** Compares in constant time. Hashing first makes both sides equally long. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** Lower-cases a host name and puts IPv6 addresses in their canonical `[...]` form. */
function normalizeHost(name: string): string {
  const url = URL.parse(`http://${name.includes(':') && !name.startsWith('[') ? `[${name}]` : name}`);
  return url?.hostname ?? name.toLowerCase();
}

function createAccessCheck(config: Config) {
  const names = ['localhost', '127.0.0.1', '::1', config.host, ...config.allowedHosts];
  if (!isLoopback(config.host)) {
    names.push(hostname(), `${hostname()}.local`);
    // Link-local IPv6 addresses carry a zone id, which never appears in a Host header.
    for (const list of Object.values(networkInterfaces())) names.push(...(list ?? []).map((a) => a.address.split('%')[0]));
  }
  const allowed = new Set(names.map(normalizeHost));

  return {
    /**
     * Protects against DNS rebinding (a web site whose name resolves to this machine) and against
     * other web sites calling the server. Returns the reason for a refusal, or null.
     */
    refuseHost(req: IncomingMessage): string | null {
      const host = URL.parse(`http://${req.headers.host ?? ''}`);
      if (!req.headers.host || !host || !allowed.has(host.hostname)) {
        return 'Host not allowed. Set GLOWTILES_ALLOWED_HOSTS to use another host name.';
      }
      // Not sent by MCP clients. Browsers always send it with WebSockets, and it must be our own page.
      const { origin } = req.headers;
      if (origin !== undefined) {
        const from = URL.parse(origin);
        const own = from && URL.parse(`${from.protocol}//${req.headers.host}`);
        if (!own || from.host !== own.host) return 'Origin not allowed';
      }
      return null;
    },
    isAuthorized(req: IncomingMessage, queryToken?: string | null): boolean {
      if (!config.token) return true;
      const bearer = /^Bearer +(.+)$/i.exec(req.headers.authorization ?? '')?.[1];
      const given = bearer ?? queryToken;
      return given != null && sameSecret(given, config.token);
    },
  };
}

function sendText(res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
  res.end(body);
}

function sendRpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  sendText(res, status, JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }), {
    'content-type': 'application/json',
    ...headers,
  });
}

/** Starts the viewer, the WebSocket and the MCP endpoint. Rejects with EADDRINUSE if the port is taken. */
export async function startServer(config: Config, state: WallState): Promise<RunningServer> {
  assertSafeBinding(config);
  const access = createAccessCheck(config);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_MESSAGE });
  const viewers = wss.clients;
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  // --- MCP over Streamable HTTP ----------------------------------------------------------------

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const id = req.headers['mcp-session-id'];
    if (typeof id === 'string') {
      const session = sessions.get(id);
      // 404 tells the client to start a new session, e.g. after a restart of this server.
      if (!session) return sendRpcError(res, 404, 'Session not found');
      // Move to the end: the map is ordered by last use.
      sessions.delete(id);
      sessions.set(id, session);
      return session.handleRequest(req, res);
    }
    if (req.method !== 'POST') return sendRpcError(res, 400, 'Mcp-Session-Id header is required');

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      maxRequestBodySize: MAX_MCP_BODY,
      onsessioninitialized: (sessionId) => {
        sessions.set(sessionId, transport);
        if (sessions.size > MAX_MCP_SESSIONS) {
          const [oldest] = sessions.values();
          void oldest.close();
        }
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    const mcp = createMcpServer({ state, viewerUrl, viewerCount });
    await mcp.connect(transport);
    // Answers anything but a valid `initialize` with an error itself.
    await transport.handleRequest(req, res);
    if (!transport.sessionId) await mcp.close();
  }

  // --- Viewer files ----------------------------------------------------------------------------

  async function serveFile(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed', { allow: 'GET, HEAD' });
    let path: string;
    try {
      path = decodeURIComponent(pathname);
    } catch {
      return sendText(res, 400, 'Bad request');
    }
    const root = resolve(config.webDir);
    const file = resolve(join(root, path.endsWith('/') ? `${path}index.html` : path));
    if (path.includes('\0') || !file.startsWith(root + sep)) return sendText(res, 404, 'Not found');

    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      if (path === '/') return sendText(res, 503, NOT_BUILT, { 'content-type': CONTENT_TYPES['.html'] });
      return sendText(res, 404, 'Not found');
    }
    const { host } = new URL(`http://${req.headers.host}`);
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': info.size,
      // Vite puts a content hash into the names of everything in assets/.
      'cache-control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      // The worker compiles custom patterns with `new Function`, hence 'unsafe-eval'.
      'content-security-policy':
        "default-src 'self'; script-src 'self' 'unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; " +
        `img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://${host} wss://${host}; ` +
        "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  // --- Requests --------------------------------------------------------------------------------

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Not new URL(url, base): a path such as //host/ would be taken for a host name.
    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname === '/api/health') {
      return sendText(res, 200, JSON.stringify({ name: 'glowtiles', version: VERSION }), { 'content-type': 'application/json' });
    }
    const refusal = access.refuseHost(req);
    if (refusal) return sendRpcError(res, 403, refusal);
    if (pathname !== '/mcp' && pathname !== '/api/auth') return serveFile(pathname, req, res);
    if (!access.isAuthorized(req)) {
      return sendRpcError(res, 401, 'Missing or wrong token: send "Authorization: Bearer <GLOWTILES_TOKEN>"', {
        'www-authenticate': 'Bearer',
      });
    }
    // Lets the viewer find out why its WebSocket was refused: browsers do not tell a 401 from a network failure.
    if (pathname === '/api/auth') return void res.writeHead(204, { 'cache-control': 'no-store' }).end();
    return handleMcp(req, res);
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    handleRequest(req, res).catch((e: Error) => {
      log(`Request ${req.method} ${req.url?.split('?')[0]} failed: ${e.message}`);
      if (res.headersSent) res.destroy();
      else sendText(res, 500, 'Internal error');
    });
  };
  let server: http.Server;
  try {
    server = config.tls ? https.createServer(config.tls, onRequest) : http.createServer(onRequest);
  } catch (e) {
    throw new Error(`Cannot use the TLS certificate and key: ${(e as Error).message}`);
  }

  // --- WebSocket -------------------------------------------------------------------------------

  const send = (ws: WebSocket, message: ServerMessage) => ws.send(JSON.stringify(message));
  const patternsMessage = (): ServerMessage => ({ type: 'patterns', patterns: state.patterns });
  const broadcast = (data: string) => {
    for (const ws of viewers) if (ws.readyState === ws.OPEN) ws.send(data);
  };
  const layoutsMessage = (): ServerMessage => ({ type: 'layouts', layouts: state.layouts });
  const onPatterns = () => broadcast(JSON.stringify(patternsMessage()));
  const onLayouts = () => broadcast(JSON.stringify(layoutsMessage()));

  // An explicit drawing can be megabytes long, so it is serialised only once.
  let sourceJson: { source: PlaySource; json: string } | undefined;
  /** The `state` message as JSON text. Build it anew for every send: the countdown in it is only right at that moment. */
  function stateJson(): string {
    const { source, ...playback } = state.nowPlaying;
    if (sourceJson?.source !== source) sourceJson = { source, json: JSON.stringify(source) };
    const rest: Omit<NowPlaying, 'source'> = { ...playback, shuffleInMs: state.shuffleInMs };
    return `{"type":"state","state":{"source":${sourceJson.json},${JSON.stringify(rest).slice(1)}}`;
  }

  let sentRevision = 0;
  let unsentState = false;
  let stateTimer: NodeJS.Timeout | undefined;
  /** Sends a new playback at once, but changes to a large one at most every LARGE_SOURCE_INTERVAL_MS. */
  function onState(): void {
    const { revision } = state.nowPlaying;
    if (stateTimer && revision === sentRevision) {
      unsentState = true;
      return;
    }
    clearTimeout(stateTimer);
    stateTimer = undefined;
    unsentState = false;
    sentRevision = revision;
    broadcast(stateJson());
    if (sourceJson!.json.length > LARGE_SOURCE) {
      stateTimer = setTimeout(() => {
        stateTimer = undefined;
        if (unsentState) onState();
      }, LARGE_SOURCE_INTERVAL_MS);
      stateTimer.unref();
    }
  }

  function handleMessage(message: ClientMessage): void {
    switch (message.type) {
      case 'play':
        state.play(message.patternId, message.params);
        break;
      case 'setParams':
        state.setParams(message.params);
        break;
      case 'setOptions':
        state.setOptions(message.options);
        break;
      case 'deletePattern':
        state.deletePattern(message.patternId);
        break;
      case 'clear':
        state.clear();
        break;
      case 'useLayout':
        state.useLayout(message.layoutId, message.params);
        break;
      case 'setPanels':
        state.setPanels(message.panels);
        break;
      case 'saveLayout':
        state.saveLayout(message.name);
        break;
      case 'deleteLayout':
        state.deleteLayout(message.layoutId);
        break;
      case 'patternError':
        if (state.reportError(message.revision, message.error)) log(`Pattern error in the viewer: ${message.error.message}`);
        break;
    }
  }

  wss.on('connection', (ws) => {
    ws.on('error', (e) => log(`WebSocket: ${e.message}`));
    ws.on('message', (data) => {
      try {
        const parsed = clientMessageSchema.safeParse(JSON.parse(String(data)));
        if (!parsed.success) throw new Error(`Invalid message: ${describeIssues(parsed.error)}`);
        handleMessage(parsed.data);
      } catch (e) {
        send(ws, { type: 'error', message: (e as Error).message });
      }
    });
    send(ws, patternsMessage());
    send(ws, layoutsMessage());
    ws.send(stateJson());
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const [pathname, query] = (req.url ?? '/').split('?');
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (pathname !== '/ws') return refuse('404 Not Found');
    if (access.refuseHost(req)) return refuse('403 Forbidden');
    // Browsers cannot set headers on a WebSocket, so the token may also come in the URL.
    if (!access.isAuthorized(req, new URLSearchParams(query).get('token'))) return refuse('401 Unauthorized');
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  // --- Start and stop --------------------------------------------------------------------------

  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(config.port, config.host, () => {
      server.off('error', fail);
      done();
    });
  });
  server.on('error', (e) => log(`Server: ${e.message}`));
  state.on('state', onState);
  state.on('patterns', onPatterns);
  state.on('layouts', onLayouts);
  state.startShuffle();

  const { port } = server.address() as AddressInfo;
  const url = localUrl(config, port);
  function viewerUrl(): string {
    return config.token ? `${url}/?token=${encodeURIComponent(config.token)}` : `${url}/`;
  }
  function viewerCount(): number {
    return viewers.size;
  }

  return {
    port,
    url,
    viewerUrl,
    viewerCount,
    close: async () => {
      state.stopShuffle();
      clearTimeout(stateTimer);
      state.off('state', onState);
      state.off('patterns', onPatterns);
      state.off('layouts', onLayouts);
      for (const ws of viewers) ws.terminate();
      await Promise.all([...sessions.values()].map((t) => t.close()));
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}
