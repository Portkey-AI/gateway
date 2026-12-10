/**
 * Offline, deterministic tests for the Grant Portkey plugin.
 *
 * Runs under the repo's jest config (`npm run test:plugins`).
 */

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
const APPROVED = {
  status: 'approved',
  decision_type: 'continue_once',
  signed_receipt: 'signed_1',
  audit_hash: 'hash_approved_123',
  request_id: 'req_approved_1',
};
const DENIED = {
  status: 'denied',
  decision: 'reject',
  receipt_id: 'rewind_123',
  audit_hash: 'hash_denied_123',
  request_id: 'req_denied_1',
};
const PENDING = {
  status: 'pending_approval',
  request_id: 'req_pending_1',
  audit_hash: 'hash_pending_123',
  approval_url: 'https://grant.example/verify/abc',
};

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
    calls.push({ url: String(input), init: (init ?? {}) as RequestInit });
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

function lastGrantLog(spy: jest.SpyInstance): any {
  const rows = spy.mock.calls
    .map((c) => String(c[0] ?? ''))
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((v) => v && v.plugin === 'grant');
  return rows[rows.length - 1] ?? null;
}

describe('Grant plugin', () => {
  let infoSpy: jest.SpyInstance;

  beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.GRANT_LOCAL_HMAC_SECRET = 'test-hmac-secret';
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = savedEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.fetch = originalFetch;
    infoSpy.mockRestore();
  });

  test('strict opt-in: no URL and no key disables the plugin with zero egress', async () => {
    const calls = mockFetch([{ body: APPROVED }]);
    const result = await handler(context(), { protectedTools: ['*'] }, 'afterRequestHook');
    expect(result.verdict).toBe(true);
    expect(result.data.status).toBe('disabled');
    expect(result.data.outcome).toBe('disabled');
    expect(result.error).toBeNull();
    expect(calls.length).toBe(0);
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
    expect(result.verdict).toBe(true);
    expect(result.data.status).toBe('disabled');
    expect(calls.length).toBe(0);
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
      expect(result.verdict).toBe(false);
      expect(result.error).toBeInstanceOf(Error);
      expect(calls.length).toBe(0);
    }
  });

  test('exact localhost HTTP is accepted and fetch is manual-redirect', async () => {
    const calls = mockFetch([{ body: APPROVED }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'http://localhost:8787/', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(true);
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe('http://localhost:8787/v1/approvals');
    expect(calls[0].init.redirect).toBe('manual');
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
    expect(result.verdict).toBe(false);
    expect(String(result.error?.message ?? '')).toMatch(/redirect refused/i);
    expect(calls.length).toBe(1);
  });

  test('oversized response bodies are capped before JSON parsing', async () => {
    const calls = mockFetch([{ raw: `{"pad":"${'x'.repeat(64 * 1024 + 10)}"}` }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(String(result.error?.message ?? '')).toMatch(/64 KiB/);
    expect(result.data.outcome).toBe('approval_timeout');
    expect(result.data.approval_reference_hash).toBeNull();
    expect(calls.length).toBe(1);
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
    expect(result.verdict).toBe(false);
    expect(String(result.error?.message ?? '')).toMatch(/64 KiB/);
  });

  test('only HMAC digest and counts are sent; raw keys and values never are', async () => {
    const calls = mockFetch([{ body: APPROVED }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(true);
    const body = JSON.parse(String(calls[0].init.body));
    expect(Object.keys(body.scope).sort()).toEqual([
      'argument_key_count',
      'arguments_hmac_sha256',
      'tool_call_id',
    ]);
    expect(body.scope.argument_key_count).toBe(3);
    const expected = createHmac('sha256', 'test-hmac-secret')
      .update(canonical(JSON.parse(TOOL_CALL.function.arguments)))
      .digest('hex');
    expect(body.scope.arguments_hmac_sha256).toBe(expected);
    const sent = String(calls[0].init.body);
    for (const leaked of ['private@example.test', 'sk-secret-123', 'argument_keys', '"api_key"', '"body"']) {
      expect(sent.includes(leaked)).toBe(false);
    }
  });

  test('approved path returns verdict true, outcome approved, and propagates/logs approval_reference_hash', async () => {
    mockFetch([{ body: APPROVED }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(true);
    expect(result.error).toBeNull();
    expect(result.data.outcome).toBe('approved');
    expect(result.data.approval_reference_hash).toBe('hash_approved_123');
    expect(result.data.checkpoint_required).toBe(false);

    const log = lastGrantLog(infoSpy);
    expect(log).toBeTruthy();
    expect(log).toEqual({
      plugin: 'grant',
      tool_call: 'send_email',
      outcome: 'approved',
      approval_reference_hash: 'hash_approved_123',
    });
  });

  test('explicit_denial path returns verdict false, outcome explicit_denial, and propagates/logs approval_reference_hash', async () => {
    const calls = mockFetch([{ body: DENIED }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(result.error).toBeNull();
    expect(result.data.outcome).toBe('explicit_denial');
    expect(result.data.reason).toBe('explicit_human_denial');
    expect(result.data.approval_reference_hash).toBe('hash_denied_123');
    expect(result.data.checkpoint_required).toBe(true);
    expect(calls.length).toBe(1);

    const log = lastGrantLog(infoSpy);
    expect(log).toBeTruthy();
    expect(log).toEqual({
      plugin: 'grant',
      tool_call: 'send_email',
      outcome: 'explicit_denial',
      approval_reference_hash: 'hash_denied_123',
    });
  });

  test('approval_timeout pending path is fail-closed, never auto-executes, and propagates/logs approval_reference_hash', async () => {
    const calls = mockFetch([{ body: PENDING }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(result.error).toBeNull();
    expect(result.data.outcome).toBe('approval_timeout');
    expect(result.data.reason).toBe('approval_pending');
    expect(result.data.approval_reference_hash).toBe('hash_pending_123');
    expect(result.data.approval_url).toBe('https://grant.example/verify/abc');
    expect(result.data.checkpoint_required).toBe(true);
    expect(calls.length).toBe(1);

    const log = lastGrantLog(infoSpy);
    expect(log).toBeTruthy();
    expect(log).toEqual({
      plugin: 'grant',
      tool_call: 'send_email',
      outcome: 'approval_timeout',
      approval_reference_hash: 'hash_pending_123',
    });
  });

  test('expired/indeterminate response is treated as approval_timeout (fail-closed)', async () => {
    mockFetch([{ body: { status: 'expired', request_id: 'req_exp', audit_hash: 'hash_expired' } }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(result.data.outcome).toBe('approval_timeout');
    expect(result.data.reason).toBe('approval_timeout');
    expect(result.data.approval_reference_hash).toBe('hash_expired');
  });

  test('network/malformed response fails closed as approval_timeout without unhandled rejection', async () => {
    mockFetch([{ raw: '{not-json' }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(result.error).toBeNull(); // handled safely, no gateway crash
    expect(result.data.outcome).toBe('approval_timeout');
    expect(result.data.reason).toBe('approval_timeout');
    expect(result.data.approval_reference_hash).toBeNull();
    expect(result.data.error_message).toBeTruthy();

    const log = lastGrantLog(infoSpy);
    expect(log).toBeTruthy();
    expect(log.outcome).toBe('approval_timeout');
    expect(log.approval_reference_hash).toBeNull();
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
    expect(result.verdict).toBe(false);
    expect(result.data.outcome).toBe('explicit_denial');
    expect(calls.length).toBe(2);
    expect(calls[1].url).toBe('https://grant.example/v1/rewind/rewind_123/auto-repair');
    expect(calls[1].init.redirect).toBe('manual');
    expect(result.data.repair_plan).toEqual({
      action: 'retry_with_redaction',
      policy_id: 'pol_1',
    });
    expect(result.data.auto_repair_status).toBe('repair_plan_emitted');
    const sent = JSON.stringify(calls);
    for (const leaked of ['private@example.test', 'sk-secret-123', '"argument_keys"', '"api_key"']) {
      expect(sent.includes(leaked)).toBe(false);
    }
  });

  test('auto-repair skips cleanly when disabled or no receipt id is supplied', async () => {
    const calls = mockFetch([{ body: { status: 'denied', decision: 'reject' } }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'], autoRepair: true },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(result.data.outcome).toBe('explicit_denial');
    expect(result.data.auto_repair_status).toBe('skipped');
    expect(calls.length).toBe(1);
  });

  test('any Exception returns a normal verdict with error data (fail-closed approval_timeout)', async () => {
    mockFetch([{ throwError: new TypeError('network down') }]);
    const result = await handler(
      context(),
      { grantBaseUrl: 'https://grant.example', protectedTools: ['*'] },
      'afterRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.data.status).toBe('approval_timeout');
    expect(result.data.outcome).toBe('approval_timeout');
    expect(result.data.approval_reference_hash).toBeNull();
    expect(result.data.error_message).toBe('network down');
  });
});
