import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The relative paths are the same from src/server (tsx) and dist/server (built).
const fromRoot = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

export const VERSION = (JSON.parse(readFileSync(fromRoot('package.json'), 'utf8')) as { version: string }).version;

export interface Config {
  host: string;
  /** 0 picks a free port. */
  port: number;
  token?: string;
  /** PEM contents. HTTPS is used when present. */
  tls?: { cert: string; key: string };
  /** Further host names under which clients may reach the server, e.g. behind a reverse proxy. */
  allowedHosts: string[];
  dataDir: string;
  webDir: string;
  openBrowser: boolean;
}

/** A problem the user can fix; printed without a stack trace. */
export class ConfigError extends Error {}

export function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const host = (env.GLOWTILES_HOST || '127.0.0.1').replace(/^\[(.*)\]$/, '$1');
  const portText = env.GLOWTILES_PORT || '3839';
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || port > 65535) {
    throw new ConfigError(`GLOWTILES_PORT must be a number from 0 to 65535, not "${portText}".`);
  }

  const { GLOWTILES_TLS_CERT: certFile, GLOWTILES_TLS_KEY: keyFile } = env;
  if (!certFile !== !keyFile) {
    throw new ConfigError('Set both GLOWTILES_TLS_CERT and GLOWTILES_TLS_KEY for HTTPS, or neither for HTTP.');
  }
  const readPem = (name: string, file: string) => {
    try {
      return readFileSync(file, 'utf8');
    } catch (e) {
      throw new ConfigError(`Cannot read ${name}: ${(e as Error).message}`);
    }
  };

  const config: Config = {
    host,
    port,
    token: env.GLOWTILES_TOKEN || undefined,
    tls:
      certFile && keyFile
        ? { cert: readPem('GLOWTILES_TLS_CERT', certFile), key: readPem('GLOWTILES_TLS_KEY', keyFile) }
        : undefined,
    allowedHosts: (env.GLOWTILES_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean),
    dataDir: env.GLOWTILES_DATA_DIR ? resolve(env.GLOWTILES_DATA_DIR) : fromRoot('data'),
    webDir: fromRoot('dist/web'),
    openBrowser: !['1', 'true', 'yes'].includes((env.GLOWTILES_NO_OPEN ?? '').toLowerCase()),
  };
  assertSafeBinding(config);
  return config;
}

/** create_pattern runs code, so the server must not be reachable from the network without a token. */
export function assertSafeBinding({ host, token }: Pick<Config, 'host' | 'token'>): void {
  if (!isLoopback(host) && !token) {
    throw new ConfigError(
      `Refusing to listen on ${host} without a token, because anyone on the network could run code through MCP. ` +
        'Set GLOWTILES_TOKEN to a long random string (e.g. `openssl rand -hex 32`), or use GLOWTILES_HOST=127.0.0.1.',
    );
  }
}

/** What to tell the user at startup if traffic may cross the network in clear text, or null. */
export function clearTextWarning({ host, tls }: Pick<Config, 'host' | 'tls'>): string | null {
  if (isLoopback(host) || tls) return null;
  return (
    `WARNING: listening on ${host} without TLS. The token and all other traffic are sent unencrypted, so anyone on the ` +
    'network path can read the token and run code through MCP. Set GLOWTILES_TLS_CERT and GLOWTILES_TLS_KEY, or put a ' +
    'reverse proxy with TLS in front.'
  );
}

/** Base URL for reaching a server with this configuration from the same machine, without a trailing slash. */
export function localUrl({ host, tls }: Pick<Config, 'host' | 'tls'>, port: number): string {
  let name = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host;
  // Certificates for local use are usually issued for the name, not the address.
  if (tls && isLoopback(name)) name = 'localhost';
  return `${tls ? 'https' : 'http'}://${name.includes(':') ? `[${name}]` : name}:${port}`;
}

/** Logging goes to stderr: stdout is the MCP channel in stdio mode. */
export function log(message: string): void {
  process.stderr.write(`[glowtiles] ${message}\n`);
}
