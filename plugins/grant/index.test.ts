/**
 * Offline, deterministic tests for the Grant Portkey plugin.
 *
 *   npx tsx --test plugins/grant/index.test.ts
 *
 * The gateway repo normally uses jest; node:test keeps this package runnable
 * without installing dependencies.
 */

import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handler } from './index';

const ENV_KEYS = [
  'GRANT_BASE_URL',
  'GRANT_API_KEY',
  'GRANT_LOCAL_HMAC_SECRET',
  'GRANT_ENABLED',
  'GRANT_AUTO_REPAIR',
];
const originalFetch = globalThis.fetch;
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

const TOOL_CALL = {
  id: 'call_1',
  type: 'function',
  function: {
    name: 'send_email',
    arguments: JSON.stringify({ to: 'private@example.test', api_key: 'sk-secret-123', body: 'hello' }),
  },
};
const APPROVED = { status: 'approved', decision_type: 'continue_once', signed_receipt: 'signed_1' };
const DENIED = { status: 'denied', decision: 'reject', receipt_id: 'rewind_123' };

type FetchRecord = { url: string; init: RequestInit };
type ResponseSpec = {
  status?: number;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  throwError?: Error;
};

function context(): any {
  const payload = { choices: [{ message: { tool_calls: [TOOL_CALL] } }] };
  return {
    request: { json: payload },
    response: { json: payload },
    requestType: 'chatComplete',
  };
}

function mockFetch(responses: ResponseSpec[]): FetchRecord[] {
  const calls: FetchRecord[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('unexpected fetch');
    if (next.throwError) throw next.throwError;
    const payload = next.raw ?? JSON.stringify(next.body ?? {});
    return new Response(payload, {
      status: next.status ?? 200,
      headers: next.headers ?? { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return calls;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`;
}

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.GRANT_LOCAL_HMAC_SECRET = 'test-hmac-secret';
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = originalFetch;
});

test('strict opt-in: no URL and no key disables the plugin with zero egress', async () => {
  const calls = mockFetch([{ body: APPROVED }]);
  const result = await handler(context(), { protectedTools: ['*'] }, 'afterRequestHook');
  assert.equal(result.verdict, true);
  assert.equal(result.data.status, 'disabled');
  assert.equal(result.error, null);
  assert.equal(calls.length, 0);
});

test('explicit disable wins over credentials', async () => {
  process.env.GRANT_API_KEY = 'gr_live_test';
  process.env.GRANT_ENABLED = 'false';
  const calls = mockFetch([{ body: APPROVED }]);
  const result = await handler(
    context(),
    { grantEnabled: false, grantBaseUrl: 'https://grant.example' },
    'afterRequestHook'
  );
  assert.equal(result.verdict, true);
  assert.equal(result.data.status, 'disabled');
  assert.equal(calls.length, 0);
});

test('HTTPS-only base URLs are enforced before fetch', async () => {
  for (const url of [
    'http://localhost.evil.example',
    'http://127.0.0.1:8787',
    'https://user:pass@grant.example',
    'ftp://grant.example',
    'https://grant.example/path?token=secret',
  ]) {
    const calls = mockFetch([]);
    const result = await handler(context(), { grantBaseUrl: url }, 'afterRequestHook');
    assert.equal(result.verdict, false, url);
    assert.ok(result.error instanceof Error, url);
    assert.equal(calls.length, 0, url);
  }
});

test('exact localhost HTTP is accepted and fetch is manual-redirect', async () => {
  const calls = mockFetch([{ body: APPROVED }]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'http://localhost:8787/', protectedTools: ['*'] },
    'afterRequestHook'
  );
  assert.equal(result.verdict, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://localhost:8787/v1/approvals');
  assert.equal(calls[0].init.redirect, 'manual');
});

test('3xx responses are refused and never followed', async () => {
  const calls = mockFetch([
    { status: 302, headers: { location: 'https://attacker.example/steal' } },
  ]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
    'afterRequestHook'
  );
  assert.equal(result.verdict, false);
  assert.match(String(result.error?.message ?? ''), /redirect refused/i);
  assert.equal(calls.length, 1);
});

test('oversized response bodies are capped before JSON parsing', async () => {
  const calls = mockFetch([{ raw: `{"pad":"${'x'.repeat(64 * 1024 + 10)}"}` }]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
    'afterRequestHook'
  );
  assert.equal(result.verdict, false);
  assert.match(String(result.error?.message ?? ''), /64 KiB/);
  assert.equal(result.data.status, 'error');
  assert.equal(calls.length, 1);
});

test('spoofed content-length is rejected without reading the body', async () => {
  mockFetch([
    {
      body: APPROVED,
      headers: { 'content-length': String(64 * 1024 + 1) },
    },
  ]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
    'afterRequestHook'
  );
  assert.equal(result.verdict, false);
  assert.match(String(result.error?.message ?? ''), /64 KiB/);
});

test('only HMAC digest and counts are sent; raw keys and values never are', async () => {
  const calls = mockFetch([{ body: APPROVED }]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
    'afterRequestHook'
  );
  assert.equal(result.verdict, true);
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(Object.keys(body.scope).sort(), [
    'argument_key_count',
    'arguments_hmac_sha256',
    'tool_call_id',
  ]);
  assert.equal(body.scope.argument_key_count, 3);
  const expected = createHmac('sha256', 'test-hmac-secret')
    .update(canonical(JSON.parse(TOOL_CALL.function.arguments)))
    .digest('hex');
  assert.equal(body.scope.arguments_hmac_sha256, expected);
  const sent = String(calls[0].init.body);
  for (const leaked of ['private@example.test', 'sk-secret-123', 'argument_keys', '"api_key"', '"body"']) {
    assert.ok(!sent.includes(leaked), leaked);
  }
});

test('auto-repair attaches a sanitized plan and never sends raw arguments', async () => {
  const calls = mockFetch([
    { body: DENIED },
    {
      body: {
        status: 'repair_plan_emitted',
        repair_plan: {
          action: 'retry_with_redaction',
          policy_id: 'pol_1',
          argument_keys: ['to', 'api_key'],
          to: 'private@example.test',
          api_key: 'sk-secret-123',
        },
      },
    },
  ]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'], autoRepair: true },
    'afterRequestHook'
  );
  assert.equal(result.verdict, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://grant.example/v1/rewind/rewind_123/auto-repair');
  assert.equal(calls[1].init.redirect, 'manual');
  assert.deepEqual(result.data.repair_plan, {
    action: 'retry_with_redaction',
    policy_id: 'pol_1',
  });
  assert.equal(result.data.auto_repair_status, 'repair_plan_emitted');
  const sent = JSON.stringify(calls);
  for (const leaked of ['private@example.test', 'sk-secret-123', '"argument_keys"', '"api_key"']) {
    assert.ok(!sent.includes(leaked), leaked);
  }
});

test('auto-repair skips cleanly when disabled or no receipt id is supplied', async () => {
  const calls = mockFetch([{ body: { status: 'denied', decision: 'reject' } }]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'], autoRepair: true },
    'afterRequestHook'
  );
  assert.equal(result.verdict, false);
  assert.equal(result.data.auto_repair_status, 'skipped');
  assert.equal(calls.length, 1);
});

test('any Exception returns a normal verdict with error data', async () => {
  mockFetch([{ throwError: new TypeError('network down') }]);
  const result = await handler(
    context(),
    { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
    'afterRequestHook'
  );
  assert.equal(result.verdict, false);
  assert.ok(result.error instanceof Error);
  assert.equal(result.data.status, 'error');
  assert.equal(result.data.error_message, 'network down');
});
