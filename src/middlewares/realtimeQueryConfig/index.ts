import { Context, Next } from 'hono';
import { POWERED_BY } from '../../globals';

// A browser cannot set headers on a WebSocket, so a browser client of
// /v1/realtime has no way to pass x-portkey-* routing headers or an
// Authorization header. This middleware lets such a client pass, as query
// parameters:
// - a small set of NON-SECRET routing settings with the same names as the
//   headers, e.g. /v1/realtime?x-portkey-provider=google;
// - an ephemeral provider token as access_token — only a Gemini Live API
//   ephemeral token (auth_tokens/…), which is minted server-side for one
//   session, expires within minutes and is meant to travel in a URL.
// Long-lived credentials are never taken from the URL (URLs end up in access
// logs and browser history): x-portkey-api-key, virtual keys, custom hosts,
// configs (an inline config can carry keys), service accounts, provider API
// keys and any setting not listed below are ignored. Each value must match
// its pattern: the Vertex region and the Azure resource name become part of
// the upstream host name, the other values part of its path or query, so URL
// delimiters (/ ? # @ : %) are never accepted. A header that is present
// always wins.
const NAME = /^[a-z0-9-]{1,64}$/;
const ALLOWED = new Map<string, RegExp>(
  (
    [
      ['provider', NAME],
      ['vertex-project-id', NAME],
      ['vertex-region', NAME],
      ['azure-resource-name', /^[A-Za-z0-9-]{1,64}$/],
      ['azure-deployment-id', /^(?=.{1,64}$)[\w-]+(?:\.[\w-]+)*$/],
      ['azure-api-version', /^[\w.-]{1,32}$/],
      ['trace-id', /^[\w.:-]{1,128}$/],
    ] as [string, RegExp][]
  ).map(([name, pattern]) => [`x-${POWERED_BY}-${name}`, pattern])
);

const EPHEMERAL_TOKEN = /^auth_tokens\/[\w-]+$/;

const fromQuery = (key: string, value: string): [string, string] | null => {
  const name = key.toLowerCase();
  if (name === 'access_token') {
    return EPHEMERAL_TOKEN.test(value)
      ? ['authorization', `Bearer ${value}`]
      : null;
  }
  return ALLOWED.get(name)?.test(value) ? [name, value] : null;
};

export const realtimeQueryConfig = async (c: Context, next: Next) => {
  const missing: [string, string][] = [];
  new URL(c.req.url).searchParams.forEach((value, key) => {
    const header = fromQuery(key, value);
    if (header && !c.req.raw.headers.has(header[0])) missing.push(header);
  });
  if (missing.length) {
    let applied = true;
    try {
      for (const [name, value] of missing) c.req.raw.headers.set(name, value);
      applied = missing.every(([n, v]) => c.req.raw.headers.get(n) === v);
    } catch {
      applied = false;
    }
    if (!applied) {
      // Immutable request headers (e.g. Workers): rebuild the request.
      const headers = new Headers(c.req.raw.headers);
      for (const [name, value] of missing) headers.set(name, value);
      (c.req as { raw: Request }).raw = new Request(c.req.raw, { headers });
    }
  }
  return next();
};
