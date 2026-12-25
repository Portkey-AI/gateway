import { HookEventType, PluginContext, PluginHandler } from '../types';
import { getCurrentContentPart, post } from '../utils';

const BASE_URL = 'https://api.ateve.ai/v1/search';
const MAX_RESULTS = 10;

interface SearchResponse {
  results?: Array<{ title?: string; url?: string; snippet?: string }>;
}

export const handler: PluginHandler = async (
  context: PluginContext,
  parameters,
  eventType: HookEventType
) => {
  const unchanged = {
    error: null,
    verdict: true,
    data: null,
    transformedData: { request: { json: null }, response: { json: null } },
    transformed: false,
  };

  if (
    eventType !== 'beforeRequestHook' ||
    !['complete', 'chatComplete'].includes(context.requestType || '')
  ) {
    return unchanged;
  }

  const { textArray } = getCurrentContentPart(context, eventType);
  const query = textArray.filter(Boolean).join(' ').trim();
  if (!query) return unchanged;

  try {
    const result = await post<SearchResponse>(
      BASE_URL,
      { query, max_results: Math.min(parameters.maxResults || 5, MAX_RESULTS) },
      {
        headers: { Authorization: `Bearer ${parameters.credentials?.apiKey}` },
      },
      parameters.timeout || 10000
    );
    const sources = (result.results || []).slice(0, MAX_RESULTS);
    if (!sources.length) return { ...unchanged, data: result };

    const searchContext = `<web_search_context>\n${sources
      .map(
        ({ title, url, snippet }, index) =>
          `[${index + 1}] ${title || ''}\nURL: ${url || ''}\n${snippet || ''}`
      )
      .join('\n')}\n</web_search_context>`;
    const json = { ...context.request.json };
    if (context.requestType === 'chatComplete') {
      const messages = [...json.messages];
      const systemIndex = messages.findIndex(
        (message) => message.role === 'system'
      );
      if (systemIndex < 0)
        messages.unshift({ role: 'system', content: searchContext });
      else
        messages[systemIndex] = {
          ...messages[systemIndex],
          content: `${messages[systemIndex].content}\n${searchContext}`,
        };
      json.messages = messages;
    } else {
      json.prompt = `${searchContext}\n${json.prompt}`;
    }

    return {
      ...unchanged,
      data: { sources },
      transformedData: { request: { json }, response: { json: null } },
      transformed: true,
    };
  } catch (error) {
    return { ...unchanged, error };
  }
};
