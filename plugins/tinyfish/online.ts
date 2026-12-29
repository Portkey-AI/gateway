import {
  HookEventType,
  PluginContext,
  PluginHandler,
  PluginParameters,
} from '../types';
import { getCurrentContentPart, HttpError, TimeoutError } from '../utils';

const BASE_URL = 'https://api.search.tinyfish.ai/';

interface TinyFishSearchItem {
  position: number;
  site_name?: string | null;
  title: string;
  snippet?: string | null;
  url: string;
}

interface TinyFishSearchResponse {
  query: string;
  total_results?: number | null;
  page?: number | null;
  results: TinyFishSearchItem[];
}

interface TinyFishSearchOptions {
  timeout?: number;
  numResults?: number;
  location?: string;
  language?: string;
  domainType?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  recencyMinutes?: number;
}

const performTinyFishSearch = async (
  query: string,
  credentials: any,
  opts: TinyFishSearchOptions = {}
) => {
  if (!query.trim() || !credentials?.apiKey) {
    return { searchResults: null, data: null };
  }

  const params = new URLSearchParams();
  params.set('query', query);

  if (opts.location) params.set('location', opts.location);
  if (opts.language) params.set('language', opts.language);
  if (opts.domainType) params.set('domain_type', opts.domainType);
  if (opts.includeDomains && opts.includeDomains.length > 0) {
    params.set('include_domains', opts.includeDomains.join(','));
  }
  if (opts.excludeDomains && opts.excludeDomains.length > 0) {
    params.set('exclude_domains', opts.excludeDomains.join(','));
  }
  if (typeof opts.recencyMinutes === 'number' && opts.recencyMinutes > 0) {
    params.set('recency_minutes', String(Math.floor(opts.recencyMinutes)));
  }

  const url = `${BASE_URL}?${params.toString()}`;
  const timeout = opts.timeout || 10000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'X-API-Key': `${credentials.apiKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      let errorBody = 'Unable to retrieve response body';
      try {
        errorBody = await response.text();
      } catch {
        // ignore read error
      }
      throw new HttpError(`HTTP error! status: ${response.status}`, {
        status: response.status,
        statusText: response.statusText,
        body: errorBody,
      });
    }

    const result = (await response.json()) as TinyFishSearchResponse;

    if (!result.results || result.results.length === 0) {
      return { searchResults: null, data: result };
    }

    const limit = opts.numResults || 5;
    const formattedResults = result.results.slice(0, limit).map((item) => ({
      title: item.title,
      url: item.url,
      snippet: item.snippet || '',
      site_name: item.site_name || undefined,
    }));

    return { searchResults: formattedResults, data: result };
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      const timeoutErr = new TimeoutError(
        `Request timed out after ${timeout}ms`,
        url,
        timeout,
        'GET'
      );
      return { searchResults: null, data: { error: timeoutErr } };
    }
    return { searchResults: null, data: { error } };
  } finally {
    clearTimeout(timer);
  }
};

const formatSearchResultsForPrompt = (
  results: Array<{
    title: string;
    url: string;
    snippet: string;
    site_name?: string;
  }>,
  prefix: string = '\n<web_search_context>',
  suffix: string = '\n</web_search_context>'
): string => {
  if (!results || results.length === 0) return '';

  let formattedText = prefix + '\n';

  results.forEach((result, index) => {
    formattedText += `[${index + 1}] "${result.title}"\n`;
    formattedText += `URL: ${result.url}\n`;
    if (result.snippet) {
      formattedText += `${result.snippet}\n`;
    }
  });

  formattedText += suffix;
  return formattedText;
};

const insertSearchResults = (
  context: PluginContext,
  searchResults: string
): Record<string, any> => {
  const json = context.request.json;
  const updatedJson = { ...json };

  if (context.requestType === 'chatComplete') {
    const messages = [...json.messages];
    const systemIndex = messages.findIndex((msg) => msg.role === 'system');

    if (systemIndex !== -1) {
      messages[systemIndex] = {
        ...messages[systemIndex],
        content: messages[systemIndex].content + searchResults,
      };
    } else {
      messages.unshift({
        role: 'system',
        content: searchResults,
      });
    }

    updatedJson.messages = messages;
  } else {
    updatedJson.prompt = searchResults + updatedJson.prompt;
  }

  return {
    request: {
      json: updatedJson,
    },
    response: {
      json: null,
    },
  };
};

export const handler: PluginHandler = async (
  context: PluginContext,
  parameters: PluginParameters,
  eventType: HookEventType
) => {
  let error = null;
  const verdict = true;
  let data = null;
  const transformedData: Record<string, any> = {
    request: {
      json: null,
    },
    response: {
      json: null,
    },
  };
  let transformed = false;

  try {
    if (
      eventType !== 'beforeRequestHook' ||
      (context.requestType !== 'complete' &&
        context.requestType !== 'chatComplete')
    ) {
      return {
        error: null,
        verdict: true,
        data: null,
        transformedData,
        transformed,
      };
    }

    const { content, textArray } = getCurrentContentPart(context, eventType);

    if (!content) {
      return {
        error: { message: 'request or response json is empty' },
        verdict: true,
        data: null,
        transformedData,
        transformed,
      };
    }

    const combinedQuery = textArray.join(' ').trim();

    const result = await performTinyFishSearch(
      combinedQuery,
      parameters.credentials,
      {
        timeout: parameters.timeout,
        numResults: parameters.numResults || 5,
        location: parameters.location,
        language: parameters.language,
        domainType: parameters.domainType,
        includeDomains: parameters.includeDomains,
        excludeDomains: parameters.excludeDomains,
        recencyMinutes: parameters.recencyMinutes,
      }
    );

    data = {
      ...result?.data,
      sources: result?.searchResults?.map((r) => ({
        title: r.title,
        url: r.url,
        snippet: r.snippet,
        site_name: r.site_name,
      })),
    };

    if (result?.searchResults) {
      const formattedResults = formatSearchResultsForPrompt(
        result.searchResults,
        parameters.prefix,
        parameters.suffix
      );

      const newTransformedData = insertSearchResults(context, formattedResults);
      Object.assign(transformedData, newTransformedData);
      transformed = true;
    }
  } catch (e: any) {
    delete e.stack;
    error = e;
  }

  return { error, verdict, data, transformedData, transformed };
};
