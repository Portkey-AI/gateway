import {
  HookEventType,
  PluginContext,
  PluginHandler,
  PluginParameters,
} from '../types';
import { post } from '../utils';

const DEFAULT_BASE = 'https://api.mastyf.ai';

/**
 * Mastyf Foresight-L: judges the tool calls in an LLM response before the agent runs them.
 * The request messages (including tool results), the tool list and the response are sent to
 * Foresight-L, which returns allow / hold / block per call with a short reason.
 */
export const handler: PluginHandler = async (
  context: PluginContext,
  parameters: PluginParameters,
  eventType: HookEventType
) => {
  let error = null;
  let verdict = true;
  let data = null;

  if (eventType !== 'afterRequestHook') {
    return { error, verdict, data };
  }

  try {
    const credentials: any = parameters.credentials || {};
    if (!credentials.apiKey) {
      throw new Error('Missing Foresight-L API key');
    }
    const base = String(credentials.apiBase || DEFAULT_BASE).replace(
      /\/+$/,
      ''
    );
    const body = {
      eventType,
      request: { json: context.request?.json ?? null },
      response: { json: context.response?.json ?? null },
      metadata: {
        foresight_review_action:
          parameters.holdAction === 'allow' ? 'allow' : 'block',
        ...(parameters.profile
          ? { foresight_profile: parameters.profile }
          : {}),
      },
    };
    const result: any = await post(
      `${base}/v1/integrations/portkey`,
      body,
      { headers: { Authorization: `Bearer ${credentials.apiKey}` } },
      parameters.timeout || 5000
    );
    verdict = result?.verdict !== false;
    data = result?.data ?? null;
  } catch (e: any) {
    delete e.stack;
    error = e;
    verdict = false;
  }

  return { error, verdict, data };
};
