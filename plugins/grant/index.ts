/**
 * Grant approval guardrail for Portkey AI Gateway (v2.5 hardened).
 *
 * Upstream path: plugins/grant/index.ts
 * Zero dependencies: global fetch, AbortController and Web Crypto only.
 * Strictly opt-in: grantBaseUrl / GRANT_BASE_URL or grantApiKey / GRANT_API_KEY
 * is required; there is no silent egress. HTTPS only (exact http://localhost is
 * the sole exception), redirects are refused, responses are capped at 64 KiB.
 * Zero custody: Grant receives tool names, call ids, argument key counts and a
 * keyed HMAC-SHA256 digest. Raw keys, values, credentials and PII never leave.
 */

import type {
  HookEventType,
  PluginContext,
  PluginHandler,
  PluginHandlerResponse,
  PluginParameters,
} from '../types';

const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_PROTECTED_TOOLS: string[] = [
  'send_email',
  'send_message',
  'issue_refund',
  'create_charge',
  'transfer_funds',
  'publish_content',
  'write_record',
  'delete_record',
  'execute_payment',
];
const RECEIPT_ID_KEYS = ['rewind_receipt_id', 'receipt_id', 'rewind_id', 'id'];
const SAFE_REPAIR_KEYS = [
  'status',
  'action',
  'kind',
  'policy_id',
  'schema_fingerprint',
  'receipt_id',
  'signed_receipt',
  'decided_at',
  'reason_code',
  'repair_plan',
  'steps',
  'operations',
];

type ToolCall = {
  id?: string;
  name?: string;
  function?: { name?: string; arguments?: unknown };
  arguments?: unknown;
};

type ApprovalBody = {
  agent_name: string;
  tool_name: string;
  summary: string;
  scope: {
    tool_call_id: string;
    argument_key_count: number;
    arguments_hmac_sha256: string;
  };
  workspace: string;
  channel: string;
};

type GrantOutcome = 'approved' | 'explicit_denial' | 'approval_timeout' | 'disabled' | 'skipped';

type GrantData = {
  approval_url: string;
  request_id: string;
  signed_receipt: string;
  status: string;
  checkpoint_required: boolean;
  grant_base_url: string;
  outcome: GrantOutcome;
  reason?: string;
  approval_reference_hash: string | null;
  session_id?: string | null;
  approval_id?: string | null;
  repair_plan?: Record<string, unknown> | null;
  auto_repair_status?: string;
  error_message?: string;
};

const encoder = new TextEncoder();

// Module-level ephemeral key for the no-config case. Web Crypto is the only
// source of randomness; Math.random() is never used as a cryptographic key.
const EPHEMERAL_HMAC_KEY: Uint8Array | null =
  typeof globalThis.crypto !== 'undefined' &&
  typeof globalThis.crypto.getRandomValues === 'function'
    ? globalThis.crypto.getRandomValues(new Uint8Array(32))
    : null;

function envValue(name: string): string {
  return typeof process !== 'undefined' && process.env ? String(process.env[name] || '') : '';
}

function envFlag(name: string): boolean {
  return ['1', 'true', 'yes', 'on'].includes(envValue(name).trim().toLowerCase());
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function bodyFor(context: PluginContext, eventType: HookEventType): unknown {
  const request = asRecord(context.request);
  const response = asRecord(context.response);
  if (eventType === 'afterRequestHook') {
    return response?.json ?? response?.body ?? response ?? request?.json ?? request?.body ?? request;
  }
  return request?.json ?? request?.body ?? request;
}

function collectToolCalls(value: unknown, depth = 0, found: ToolCall[] = []): ToolCall[] {
  if (depth > 6 || value === null || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    for (const item of value) collectToolCalls(item, depth + 1, found);
    return found;
  }
  const record = asRecord(value);
  if (!record) return found;
  const fn = asRecord(record.function);
  const isToolCall =
    (typeof fn?.name === 'string' && fn.name.length > 0) ||
    (typeof record.name === 'string' && 'arguments' in record);
  if (isToolCall) {
    found.push(record as ToolCall);
    return found;
  }
  for (const key of ['choices', 'output', 'tool_calls', 'messages', 'tools', 'message', 'delta']) {
    if (key in record) collectToolCalls(record[key], depth + 1, found);
  }
  return found;
}

function toolInfo(call: ToolCall): { name: string; args: unknown; id: string } {
  const fn = asRecord(call.function);
  const name = String(fn?.name ?? call.name ?? '').slice(0, 120);
  const rawArgs = fn?.arguments ?? call.arguments ?? {};
  let args: unknown = rawArgs;
  if (typeof rawArgs === 'string') {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      args = { unparsed: true };
    }
  }
  return { name, args, id: String(call.id ?? '').slice(0, 120) };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = asRecord(value);
  if (!record) return JSON.stringify(value ?? null);
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`;
}

function hmacKey(apiKey: string): Uint8Array {
  const secret = String(envValue('GRANT_LOCAL_HMAC_SECRET') || apiKey || '');
  if (secret) return encoder.encode(secret);
  if (EPHEMERAL_HMAC_KEY) return EPHEMERAL_HMAC_KEY;
  throw new Error('No cryptographic HMAC key is available');
}

async function argumentsHmacSha256(args: unknown, apiKey: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto HMAC-SHA256 is unavailable');
  const key = await subtle.importKey(
    'raw',
    hmacKey(apiKey) as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await subtle.sign('HMAC', key, encoder.encode(canonical(args)));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function normalizeBaseUrl(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) throw new Error('Grant requires grantBaseUrl or GRANT_BASE_URL');
  const url = new URL(text);
  if (url.username || url.password) throw new Error('Grant base URL must not contain userinfo');
  if (url.search || url.hash) throw new Error('Grant base URL must not contain a query or fragment');
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLocalhost = hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) {
    throw new Error('Grant base URL must use HTTPS (only exact http://localhost is allowed)');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function isProtected(name: string, protectedTools: string[]): boolean {
  if (protectedTools.includes('*')) return true;
  const needle = name.trim().toLowerCase();
  return protectedTools.some((tool) => tool.trim().toLowerCase() === needle);
}

function emptyData(baseUrl: string, outcome: GrantOutcome = 'skipped'): GrantData {
  return {
    approval_url: '',
    request_id: '',
    signed_receipt: '',
    status: '',
    checkpoint_required: false,
    grant_base_url: baseUrl,
    outcome,
    approval_reference_hash: null,
    session_id: null,
    approval_id: null,
  };
}

function receiptId(body: Record<string, unknown>): string {
  for (const key of RECEIPT_ID_KEYS) {
    const value = body[key];
    if (value !== undefined && value !== null && String(value).trim()) {
      return String(value).trim().slice(0, 120);
    }
  }
  return '';
}

function safeString(value: unknown, max = 200): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.slice(0, max);
}

function approvalReferenceHash(body: Record<string, unknown>): string | null {
  return (
    safeString(body.approval_reference_hash) ??
    safeString(body.audit_hash) ??
    safeString(body.audit_reference_hash) ??
    safeString(body.reference_hash) ??
    null
  );
}

function classifyOutcome(
  statusCode: number,
  body: Record<string, unknown>
): { outcome: 'approved' | 'explicit_denial' | 'approval_timeout'; reason: string } {
  const status = String(body.status ?? '').trim().toLowerCase();
  const decisionType = String(body.decision_type ?? body.decision ?? '').trim().toLowerCase();

  const approved =
    statusCode < 400 &&
    (status === 'approved' ||
      ['continue_once', 'always_allow', 'approve', 'always', 'auto_rule', 'allow'].includes(decisionType));
  if (approved) {
    return { outcome: 'approved', reason: 'human_approved' };
  }

  const denied =
    ['denied', 'rejected', 'cancelled', 'canceled', 'declined', 'blocked', 'blocked_by_human'].includes(status) ||
    ['reject', 'rejected', 'deny', 'denied', 'decline', 'declined', 'cancel', 'cancelled', 'canceled', 'block'].includes(
      decisionType
    );
  if (denied) {
    return { outcome: 'explicit_denial', reason: 'explicit_human_denial' };
  }

  // Pending, expired, unknown, indeterminate, 5xx, or any other non-approved state:
  // fail closed and never auto-execute.
  if (statusCode >= 500) {
    return { outcome: 'approval_timeout', reason: `grant_http_${statusCode}` };
  }
  if (status === 'expired' || status === 'timeout' || status === 'timed_out') {
    return { outcome: 'approval_timeout', reason: 'approval_timeout' };
  }
  if (
    status === 'pending' ||
    status === 'pending_approval' ||
    status === 'pending_auth' ||
    status === 'action_paused_pending_human_sign_in'
  ) {
    return { outcome: 'approval_timeout', reason: 'approval_pending' };
  }
  return { outcome: 'approval_timeout', reason: 'approval_indeterminate' };
}

function logOutcome(toolCall: string, outcome: GrantOutcome, approvalRefHash: string | null): void {
  try {
    console.info(
      JSON.stringify({
        plugin: 'grant',
        tool_call: String(toolCall || '').slice(0, 120),
        outcome,
        approval_reference_hash: approvalRefHash ?? null,
      })
    );
  } catch {
    // Logging must never break the guardrail path.
  }
}

function safeRepairPlan(body: Record<string, unknown>): Record<string, unknown> | null {
  const candidate = asRecord(body.repair_plan ?? body.plan ?? body);
  if (!candidate) return null;
  const safe: Record<string, unknown> = {};
  for (const key of SAFE_REPAIR_KEYS) {
    const value = candidate[key];
    if (typeof value === 'string') safe[key] = value.slice(0, 200);
    else if (typeof value === 'number' || typeof value === 'boolean') safe[key] = value;
    else if (Array.isArray(value) && (key === 'steps' || key === 'operations')) {
      safe[key] = value.slice(0, 20).map((item) => {
        const step = asRecord(item);
        if (!step) return String(item).slice(0, 200);
        const clean: Record<string, unknown> = {};
        for (const stepKey of SAFE_REPAIR_KEYS) {
          const stepValue = step[stepKey];
          if (typeof stepValue === 'string') clean[stepKey] = stepValue.slice(0, 200);
          else if (typeof stepValue === 'number' || typeof stepValue === 'boolean') clean[stepKey] = stepValue;
        }
        return clean;
      });
    }
  }
  return Object.keys(safe).length > 0 ? safe : null;
}

async function readCappedJson(response: globalThis.Response): Promise<Record<string, unknown>> {
  const declared = response.headers?.get?.('content-length') ?? '';
  if (/^\d+$/.test(declared) && Number(declared) > MAX_RESPONSE_BYTES) {
    throw new Error('Grant response exceeds 64 KiB');
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    // Fallback for runtimes without body streams.
    const text = await response.text();
    if (encoder.encode(text).byteLength > MAX_RESPONSE_BYTES) {
      throw new Error('Grant response exceeds 64 KiB');
    }
    if (!text) return {};
    return asRecord(JSON.parse(text)) ?? {};
  }
  const pieces: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw new Error('Grant response exceeds 64 KiB');
      pieces.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // stream already closed
    }
  }
  if (total === 0) return {};
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const piece of pieces) {
    merged.set(piece, offset);
    offset += piece.byteLength;
  }
  return asRecord(JSON.parse(new TextDecoder().decode(merged))) ?? {};
}

async function postGrantJson(
  url: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  timeoutMs: number
): Promise<{ status: number; body: Record<string, unknown> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: globalThis.Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: 'manual',
    });
  } finally {
    clearTimeout(timer);
  }
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Grant redirect refused (${response.status})`);
  }
  return { status: response.status, body: await readCappedJson(response) };
}

async function maybeAutoRepair(
  enabled: boolean,
  checkpoint: Record<string, unknown>,
  scope: ApprovalBody['scope'],
  toolName: string,
  baseUrl: string,
  headers: Record<string, string>,
  workspace: string,
  timeoutMs: number
): Promise<{ status: string; receipt_id?: string; repair_plan?: Record<string, unknown> | null; error?: string }> {
  if (!enabled) return { status: 'skipped' };
  const receipt = receiptId(checkpoint);
  if (!receipt) return { status: 'skipped' };
  try {
    const { status, body } = await postGrantJson(
      `${baseUrl}/v1/rewind/${encodeURIComponent(receipt)}/auto-repair`,
      headers,
      {
        agent_name: 'portkey-gateway',
        tool_name: toolName.slice(0, 120),
        workspace: workspace.slice(0, 60),
        scope,
        channel: 'portkey_plugin',
      },
      timeoutMs
    );
    if (status >= 400) {
      return { status: 'error', receipt_id: receipt, error: `http_${status}`, repair_plan: null };
    }
    return {
      status: String(body.status || 'repair_plan_emitted'),
      receipt_id: receipt,
      repair_plan: safeRepairPlan(body),
    };
  } catch {
    return {
      status: 'error',
      receipt_id: receipt,
      error: 'auto_repair_unavailable',
      repair_plan: null,
    };
  }
}

export const handler: PluginHandler = async (
  context: PluginContext,
  parameters: PluginParameters,
  eventType: HookEventType
): Promise<PluginHandlerResponse> => {
  let baseUrl = '';
  try {
    const explicitUrl = String(parameters.grantBaseUrl ?? '').trim() || envValue('GRANT_BASE_URL');
    const apiKey = String(parameters.credentials?.grantApiKey ?? '').trim() || envValue('GRANT_API_KEY');
    const envEnabledRaw = envValue('GRANT_ENABLED');
    const explicitlyDisabled =
      parameters.grantEnabled === false ||
      (parameters.grantEnabled !== true && envEnabledRaw !== '' && !envFlag('GRANT_ENABLED'));

    // Strict opt-in: no implicit hosted target and no silent network call.
    if (explicitlyDisabled || (!explicitUrl && !apiKey)) {
      return {
        error: null,
        verdict: true,
        data: { ...emptyData('', 'disabled'), status: 'disabled', checkpoint_required: false },
        transformed: false,
      };
    }

    baseUrl = normalizeBaseUrl(explicitUrl || 'https://grant-approve.vercel.app');
    const protectedTools: string[] = Array.isArray(parameters.protectedTools)
      ? parameters.protectedTools.map(String)
      : DEFAULT_PROTECTED_TOOLS;
    const agentName = String(parameters.agentName || 'portkey-gateway').slice(0, 120);
    const workspace = String(parameters.workspace || 'public').slice(0, 60);
    const timeoutMs = Math.max(250, Math.min(30_000, Number(parameters.timeoutMs) || 2000));
    const autoRepair =
      parameters.autoRepair !== undefined ? parameters.autoRepair === true : envFlag('GRANT_AUTO_REPAIR');

    const calls = collectToolCalls(bodyFor(context, eventType)).filter((call) => {
      const { name } = toolInfo(call);
      return name.length > 0 && isProtected(name, protectedTools);
    });

    if (calls.length === 0) {
      return { error: null, verdict: true, data: emptyData(baseUrl, 'skipped'), transformed: false };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    let lastApproved: GrantData | null = null;
    for (const call of calls) {
      const { name, args, id } = toolInfo(call);
      const scope: ApprovalBody['scope'] = {
        tool_call_id: id,
        argument_key_count: Object.keys(asRecord(args) ?? {}).length,
        arguments_hmac_sha256: await argumentsHmacSha256(args, apiKey),
      };
      const body: ApprovalBody = {
        agent_name: agentName,
        tool_name: name,
        summary: `Allow the assistant to call ${name}?`,
        scope,
        workspace,
        channel: 'portkey_plugin',
      };

      let response: { status: number; body: Record<string, unknown> };
      try {
        response = await postGrantJson(`${baseUrl}/v1/approvals`, headers, body, timeoutMs);
      } catch (err) {
        // Network/abort/malformed response: fail closed as approval_timeout (indeterminate).
        const message = err instanceof Error ? err.message.slice(0, 200) : 'grant_unavailable';
        const data: GrantData = {
          ...emptyData(baseUrl, 'approval_timeout'),
          status: 'approval_timeout',
          checkpoint_required: true,
          outcome: 'approval_timeout',
          reason: 'approval_timeout',
          error_message: message,
        };
        logOutcome(name, 'approval_timeout', null);
        return { error: null, verdict: false, data, transformed: false };
      }

      const payload = response.body;
      const decision = classifyOutcome(response.status, payload);
      const refHash = approvalReferenceHash(payload);
      const data: GrantData = {
        approval_url: String(payload.approval_url ?? ''),
        request_id: String(payload.request_id ?? payload.id ?? ''),
        signed_receipt: String(payload.signed_receipt ?? ''),
        status: String(payload.status ?? (decision.outcome === 'approved' ? 'approved' : decision.reason)),
        checkpoint_required: decision.outcome !== 'approved',
        grant_base_url: baseUrl,
        outcome: decision.outcome,
        reason: decision.reason,
        approval_reference_hash: refHash,
        session_id: safeString(payload.session_id),
        approval_id: safeString(payload.approval_id),
      };

      logOutcome(name, decision.outcome, refHash);

      if (decision.outcome !== 'approved') {
        const repair = await maybeAutoRepair(
          autoRepair,
          payload,
          scope,
          name,
          baseUrl,
          headers,
          workspace,
          timeoutMs
        );
        data.repair_plan = repair.repair_plan ?? null;
        data.auto_repair_status = repair.status;
        return { error: null, verdict: false, data, transformed: false };
      }
      lastApproved = data;
    }

    const approvedData: GrantData = lastApproved ?? {
      ...emptyData(baseUrl, 'approved'),
      outcome: 'approved',
      status: 'approved',
      checkpoint_required: false,
    };
    return { error: null, verdict: true, data: approvedData, transformed: false };
  } catch (error) {
    // Fail closed. No crash, no auto-execute.
    const normalized = error instanceof Error ? error : new Error(String(error));
    const data: GrantData = {
      ...emptyData(baseUrl, 'approval_timeout'),
      status: 'error',
      checkpoint_required: true,
      outcome: 'approval_timeout',
      reason: 'grant_error',
      error_message: normalized.message.slice(0, 200),
    };
    logOutcome('', 'approval_timeout', null);
    return {
      error: normalized,
      verdict: false,
      data,
      transformed: false,
    };
  }
};

export default handler;
