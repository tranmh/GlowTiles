/** The access token of the page (only needed if the server has GLOWTILES_TOKEN set). */
const STORAGE_KEY = 'glowtiles-token';

/**
 * Takes the token from the address, where it wins over a stored one, or from an earlier load of this
 * tab. It is then kept in sessionStorage and removed from the address bar.
 */
export function readToken(): string | null {
  const url = new URL(location.href);
  const given = url.searchParams.get('token');
  try {
    if (given) sessionStorage.setItem(STORAGE_KEY, given);
    if (given !== null) {
      url.searchParams.delete('token');
      history.replaceState(history.state, '', url);
    }
    return given || sessionStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage is blocked. The token stays in the address, or reloading the page would lose it.
    return given || null;
  }
}

export function forgetToken(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage is blocked, so nothing was stored either.
  }
}

/** Whether the server can be reached but does not accept the token. */
export async function isDenied(token: string | null): Promise<boolean> {
  try {
    const { status } = await fetch('/api/auth', {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return status === 401;
  } catch {
    return false;
  }
}
