import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { LIMITS } from '../engine/index.js';
import { localUrl, log, VERSION, type Config } from './config.js';

/**
 * fetch() for a server that uses our own, possibly self-signed, certificate. Node's global fetch only
 * takes additional certificates from the environment, so this pins the configured one instead.
 */
function createPinnedFetch(cert: string): FetchLike {
  const { fingerprint256 } = new X509Certificate(cert);
  const agent = new https.Agent({
    keepAlive: true,
    ca: cert,
    allowPartialTrustChain: true,
    checkServerIdentity: (_host, peer) =>
      peer.fingerprint256 === fingerprint256 ? undefined : new Error('The server uses another certificate than GLOWTILES_TLS_CERT'),
  });
  return (url, init = {}) =>
    new Promise((done, fail) => {
      const req = https.request(url, {
        agent,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init.headers)),
        signal: init.signal ?? undefined,
      });
      req.on('error', fail);
      req.on('response', (res) => {
        const status = res.statusCode ?? 500;
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) headers.set(name, String(value));
        const empty = [204, 205, 304].includes(status);
        if (empty) res.resume();
        done(new Response(empty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>), { status, headers }));
      });
      req.end(init.body as string | undefined);
    });
}

function fetchFor(config: Config): FetchLike {
  return config.tls ? createPinnedFetch(config.tls.cert) : fetch;
}

/** Whether the configured port is held by a GlowTiles server with the same TLS setting. */
export async function isGlowTilesRunning(config: Config): Promise<boolean> {
  try {
    const response = await fetchFor(config)(`${localUrl(config, config.port)}/api/health`, { signal: AbortSignal.timeout(2000) });
    return ((await response.json()) as { name?: unknown }).name === 'glowtiles';
  } catch {
    return false;
  }
}

/** Connects to the MCP endpoint of the GlowTiles server that is running on the configured port. */
export async function connectToRunning(config: Config): Promise<Client> {
  const client = new Client({ name: 'glowtiles-stdio-proxy', version: VERSION });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${localUrl(config, config.port)}/mcp`), {
      fetch: fetchFor(config),
      requestInit: config.token ? { headers: { authorization: `Bearer ${config.token}` } } : undefined,
    }),
  );
  return client;
}

/** Whether the running instance refused the size of a request. */
const isTooLarge = (e: unknown): boolean => e instanceof StreamableHTTPError && e.code === 413;

/**
 * An MCP server without tools of its own: it passes everything on to `client`. If the instance behind
 * it goes away, `reconnect` supplies a new one and the call is repeated once.
 */
export function createProxyServer(client: Client, reconnect: () => Promise<Client>): Server {
  let current = Promise.resolve(client);

  async function forward<T>(action: (client: Client) => Promise<T>): Promise<T> {
    const used = current;
    try {
      return await action(await used);
    } catch (e) {
      // A regular answer from the instance, only negative. Everything else means that it is gone.
      if ((e instanceof McpError && e.code !== ErrorCode.ConnectionClosed) || isTooLarge(e)) throw e;
      if (current === used) {
        log(`Lost the running instance (${(e as Error).message}), reconnecting`);
        void used.then((c) => c.close()).catch(() => {});
        current = reconnect();
        // The rejection is reported by the await below; later calls then try again.
        current.catch(() => {});
      }
      return action(await current);
    }
  }

  const server = new Server(
    { name: 'glowtiles', version: VERSION },
    { capabilities: { tools: {} }, instructions: client.getInstructions() },
  );
  server.setRequestHandler(ListToolsRequestSchema, ({ params }) => forward((c) => c.listTools(params)));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      return await forward((c) => c.callTool(params));
    } catch (e) {
      if (isTooLarge(e)) {
        const text = `The request is too large. Send at most ${LIMITS.maxTotalColors} colours, or use create_pattern instead.`;
        return { content: [{ type: 'text', text }], isError: true };
      }
      return { content: [{ type: 'text', text: `The GlowTiles server cannot be reached: ${(e as Error).message}` }], isError: true };
    }
  });
  return server;
}
