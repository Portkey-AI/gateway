import {
  HookEventType,
  PluginContext,
  PluginHandler,
  PluginParameters,
} from '../types';
import { post } from '../utils';
import { restore } from './restore';

const DEFAULT_API_BASE = 'https://allius.app/v1';

/**
 * The map from each stand-in to its real value, kept for the length of one
 * request. Keyed by the hook context, which the gateway hands to both the
 * beforeRequest and afterRequest hooks of a request, so the map is never
 * written into the request, its metadata or a log, and is dropped with the
 * request.
 */
const maps = new WeakMap<object, Record<string, string>>();

type Credentials = { apiKey?: string; apiBase?: string };

interface RedactResponse {
  text: string;
  map: Record<string, string>;
}

const redactOptions = (parameters: PluginParameters<Credentials>) => {
  const options: Record<string, unknown> = {};
  if (parameters.mode) options.mode = parameters.mode;
  if (typeof parameters.organisations === 'boolean')
    options.organisations = parameters.organisations;
  if (typeof parameters.strict === 'boolean')
    options.strict = parameters.strict;
  return options;
};

type Slot = { get: () => string; set: (text: string) => void };

const field = (holder: any, key: string | number): Slot => ({
  get: () => holder[key],
  set: (text) => (holder[key] = text),
});

/** Every text in the request: all messages, not only the last, and the system prompt. */
const requestTexts = (json: any, requestType?: string) => {
  const slots: Slot[] = [];
  const addContent = (holder: any, key: string) => {
    const content = holder?.[key];
    if (typeof content === 'string') {
      slots.push(field(holder, key));
    } else if (Array.isArray(content)) {
      content.forEach((part: any) => {
        if (part?.type === 'text' && typeof part.text === 'string') {
          slots.push(field(part, 'text'));
        }
      });
    }
  };
  if (requestType === 'chatComplete' || requestType === 'messages') {
    if (requestType === 'messages') addContent(json, 'system');
    (json.messages ?? []).forEach((message: any) =>
      addContent(message, 'content')
    );
  } else if (requestType === 'complete') {
    if (typeof json.prompt === 'string') addContent(json, 'prompt');
    else if (Array.isArray(json.prompt)) {
      json.prompt.forEach((_: unknown, i: number) => {
        if (typeof json.prompt[i] === 'string')
          slots.push(field(json.prompt, i));
      });
    }
  }
  return slots;
};

/** Every text in the reply: each choice, or each text block of a Messages reply. */
const responseTexts = (json: any, requestType?: string) => {
  const slots: Slot[] = [];
  if (requestType === 'chatComplete') {
    (json.choices ?? []).forEach((choice: any) => {
      if (typeof choice?.message?.content === 'string')
        slots.push(field(choice.message, 'content'));
    });
  } else if (requestType === 'complete') {
    (json.choices ?? []).forEach((choice: any) => {
      if (typeof choice?.text === 'string') slots.push(field(choice, 'text'));
    });
  } else if (requestType === 'messages') {
    (json.content ?? []).forEach((block: any) => {
      if (block?.type === 'text' && typeof block.text === 'string')
        slots.push(field(block, 'text'));
    });
  }
  return slots;
};

/**
 * The text was not checked, so it must not go out as if it had been. This is a failed verdict
 * rather than an error on purpose: the gateway passes a check that errors unless failOnError is
 * set, so an error would let the unredacted request through by default. A failed verdict blocks
 * it whenever the guardrail has deny set.
 */
const notChecked = (message: string, transformedData: Record<string, any>) => ({
  error: null,
  verdict: false,
  data: { error: `Allius could not check the request: ${message}` },
  transformedData,
});

export const handler: PluginHandler<Credentials> = async (
  context: PluginContext,
  parameters: PluginParameters<Credentials>,
  eventType: HookEventType
) => {
  const transformedData: Record<string, any> = {
    request: { json: null },
    response: { json: null },
  };

  if (eventType === 'afterRequestHook') {
    const map = maps.get(context);
    const reply = context.response?.json;
    // No map: nothing was replaced. No reply body: a streamed reply, which afterRequest hooks do not see.
    if (!map || parameters.restore === false || !reply) {
      return { error: null, verdict: true, data: null, transformedData };
    }
    const json = structuredClone(reply);
    let changed = false;
    for (const slot of responseTexts(json, context.requestType)) {
      const before = slot.get();
      const after = restore(before, map);
      if (after !== before) {
        slot.set(after);
        changed = true;
      }
    }
    if (changed) transformedData.response.json = json;
    return {
      error: null,
      verdict: true,
      data: { restored: changed },
      transformedData,
      transformed: changed,
    };
  }

  const apiKey = parameters.credentials?.apiKey;
  if (!apiKey) {
    return notChecked(
      "'parameters.credentials.apiKey' must be set",
      transformedData
    );
  }
  if (context.requestType === 'embed') {
    return {
      error: null,
      verdict: true,
      data: { skipped: 'embed requests are not redacted' },
      transformedData,
    };
  }

  const json = structuredClone(context.request?.json ?? {});
  const slots = requestTexts(json, context.requestType);
  const apiBase = (parameters.credentials?.apiBase || DEFAULT_API_BASE).replace(
    /\/+$/,
    ''
  );
  const map: Record<string, string> = {};

  try {
    for (const slot of slots) {
      const text = slot.get();
      if (!text.trim()) continue;
      const result = await post<RedactResponse>(
        `${apiBase}/redact`,
        {
          text,
          // The same person keeps the same stand-in across every message.
          ...(Object.keys(map).length ? { map } : {}),
          ...redactOptions(parameters),
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'X-Allius-Source': 'portkey',
          },
        },
        parameters.timeout
      );
      slot.set(result.text);
      Object.assign(map, result.map);
    }
  } catch (e: any) {
    return notChecked(e?.message ?? String(e), transformedData);
  }

  const replaced = Object.keys(map).length;
  if (replaced === 0) {
    return { error: null, verdict: true, data: { replaced }, transformedData };
  }
  maps.set(context, map);
  transformedData.request.json = json;
  return {
    error: null,
    verdict: true,
    data: { replaced },
    transformedData,
    transformed: true,
  };
};
