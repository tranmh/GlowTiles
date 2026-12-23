#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { clearTextWarning, ConfigError, loadConfig, localUrl, log, VERSION, type Config } from './config.js';
import { startServer, type RunningServer } from './http.js';
import { createMcpServer, type McpContext } from './mcp.js';
import { connectToRunning, createProxyServer, isGlowTilesRunning } from './proxy.js';
import { slowSandboxWarning } from './sandbox.js';
import { WallState } from './state.js';
import { LayoutStore, PatternStore } from './store.js';

const USAGE = `Usage: glowtiles [--stdio]

Serves the light panel viewer and an MCP endpoint (/mcp) on http://127.0.0.1:3839.
  --stdio     additionally speak MCP on stdin/stdout, for clients that launch the server themselves
  --version   print the version
  --help      print this help

Environment: GLOWTILES_PORT, GLOWTILES_HOST, GLOWTILES_TOKEN, GLOWTILES_TLS_CERT, GLOWTILES_TLS_KEY,
GLOWTILES_ALLOWED_HOSTS, GLOWTILES_DATA_DIR, GLOWTILES_NO_OPEN. See README.md.
`;

let local: RunningServer | undefined;

/** Starts the server in this process. Returns null if a GlowTiles server already holds the port. */
async function startLocal(config: Config): Promise<McpContext | null> {
  const state = new WallState(new PatternStore(config.dataDir), new LayoutStore(config.dataDir));
  // Several attempts, because the other process may be just starting or just stopping.
  for (let attempt = 1; ; attempt++) {
    try {
      local = await startServer(config, state);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      if (await isGlowTilesRunning(config)) return null;
      if (attempt === 4) {
        throw new ConfigError(
          `Port ${config.port} is in use by another program (or by a GlowTiles with different TLS settings). ` +
            'Set GLOWTILES_PORT to a free port.',
        );
      }
      await sleep(300);
    }
  }
  log(`Viewer: ${local.url}/${config.token ? '?token=<GLOWTILES_TOKEN>' : ''}`);
  log(`MCP over HTTP: ${local.url}/mcp`);
  for (const warning of [clearTextWarning(config), slowSandboxWarning()]) if (warning) log(warning);
  return { state, viewerUrl: local.viewerUrl, viewerCount: local.viewerCount };
}

/** An MCP client for the wall, wherever it runs. Used by the proxy when the other instance has stopped. */
async function connectAnywhere(config: Config): Promise<Client> {
  const context = await startLocal(config);
  if (!context) return connectToRunning(config);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(context).connect(serverSide);
  const client = new Client({ name: 'glowtiles-stdio', version: VERSION });
  await client.connect(clientSide);
  return client;
}

/** Opens the viewer, unless a page that was still open has reconnected by itself. */
async function openViewer({ viewerUrl, viewerCount }: McpContext): Promise<void> {
  await sleep(2000);
  if (viewerCount() > 0) return;
  const { platform, env } = process;
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return;
  const [command, ...args] =
    platform === 'darwin' ? ['open'] : platform === 'win32' ? ['cmd', '/c', 'start', '""'] : ['xdg-open'];
  const child = spawn(command, [...args, viewerUrl()], { detached: true, stdio: 'ignore' });
  child.on('error', () => log('Could not open a browser; open the viewer address yourself.'));
  child.unref();
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help')) return void process.stdout.write(USAGE);
  if (args.includes('--version')) return void process.stdout.write(`${VERSION}\n`);
  const unknown = args.find((a) => a !== '--stdio');
  if (unknown) throw new ConfigError(`Unknown argument "${unknown}".\n${USAGE}`);
  const stdio = args.includes('--stdio');

  const config = loadConfig();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void Promise.race([local?.close(), sleep(1000)]).finally(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  // Pattern code under test can leave rejected promises behind, which must not end the server.
  process.on('unhandledRejection', (e) => log(`Unhandled rejection: ${String((e as Error)?.message ?? e)}`));

  const context = await startLocal(config);
  if (!stdio) {
    if (!context) throw new ConfigError(`GlowTiles is already running at ${localUrl(config, config.port)}/`);
  } else {
    // The client ends the session by closing stdin.
    process.stdin.on('end', stop).on('close', stop);
    if (context) {
      await createMcpServer(context).connect(new StdioServerTransport());
    } else {
      log(`GlowTiles is already running at ${localUrl(config, config.port)}/, forwarding to it`);
      const client = await connectToRunning(config);
      await createProxyServer(client, () => connectAnywhere(config)).connect(new StdioServerTransport());
    }
    log('MCP over stdio: ready');
  }
  if (context && config.openBrowser) await openViewer(context);
}

main().catch((e: Error) => {
  log(e instanceof ConfigError ? e.message : `Cannot start: ${e.message}`);
  process.exit(1);
});
