import { Context } from 'hono';
import { env } from 'hono/adapter';
import { HEADER_KEYS } from '../../globals';
import { cacheGet, cacheSet } from './cache';
import { fetchEnvelope } from './client';

const DEFAULT_TTL_MS = 60000;

function parseInlineConfig(configHeader?: string): boolean {
  if (!configHeader) return false;
  try {
    const parsed = JSON.parse(configHeader);
    return parsed !== null && typeof parsed === 'object';
  } catch {
    return false;
  }
}

function getEnv(c: Context, key: string): string | undefined {
  try {
    const fromAdapter = (env(c) as any)?.[key];
    if (fromAdapter) return fromAdapter;
  } catch {
    // fall through to process.env
  }
  return (globalThis as any)?.process?.env?.[key];
}

export const configResolver = async (c: Context, next: any) => {
  const headers = Object.fromEntries(c.req.raw.headers);
  const configHeader = headers[HEADER_KEYS.CONFIG];
  const apiKey = headers[HEADER_KEYS.API_KEY];

  if (parseInlineConfig(configHeader)) return next();

  const configId =
    configHeader && !parseInlineConfig(configHeader)
      ? configHeader.trim()
      : undefined;
  if (!configId && !apiKey) return next();

  const baseUrl = getEnv(c, 'CONFIG_SERVICE_URL');
  if (!baseUrl) return next();

  const cacheKey = `resolve:${apiKey ?? ''}:${configId ?? ''}`;
  const ttl = Number(getEnv(c, 'CONFIG_RESOLVER_TTL_MS') || DEFAULT_TTL_MS);
  const cached = await cacheGet(cacheKey);
  if (cached) {
    c.set('resolvedConfig', cached.config);
    c.set('configEnvelope', cached);
    return next();
  }

  const result = await fetchEnvelope(
    baseUrl,
    getEnv(c, 'CONFIG_SERVICE_TOKEN'),
    {
      apiKey,
      configId,
    }
  );

  if (result.status !== 200 || !result.envelope) {
    const status = result.status === 401 ? 401 : 404;
    return c.json(
      { status: 'failure', error: result.error ?? 'config_resolution_failed' },
      status as any
    );
  }

  await cacheSet(cacheKey, result.envelope, ttl);
  c.set('resolvedConfig', result.envelope.config);
  c.set('configEnvelope', result.envelope);
  return next();
};
