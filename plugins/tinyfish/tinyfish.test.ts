import { handler as onlineHandler } from './online';
import { PluginContext } from '../types';

const mockCreds = {
  apiKey: 'tf_test_key_123',
};

const sampleResponse = {
  query: 'TinyFish web search',
  total_results: 3,
  page: 0,
  results: [
    {
      position: 1,
      site_name: 'tinyfish.ai',
      title: 'TinyFish - Web Infrastructure for AI Agents',
      snippet: 'Live web search, page fetch and browser automation APIs.',
      url: 'https://tinyfish.ai',
    },
    {
      position: 2,
      site_name: 'docs.tinyfish.ai',
      title: 'TinyFish Docs',
      snippet: 'Developer documentation for TinyFish APIs and MCP.',
      url: 'https://docs.tinyfish.ai',
    },
    {
      position: 3,
      site_name: 'github.com',
      title: 'tinyfish-io on GitHub',
      snippet: 'Open-source integrations and recipes for TinyFish.',
      url: 'https://github.com/tinyfish-io',
    },
  ],
};

describe('TinyFish Online Search Plugin', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('should inject web search context into chatComplete without a system message', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => sampleResponse,
    });
    global.fetch = fetchMock as any;

    const context: Partial<PluginContext> = {
      request: {
        text: 'What is TinyFish?',
        json: {
          messages: [{ role: 'user', content: 'What is TinyFish?' }],
        },
      },
      requestType: 'chatComplete',
    };

    const result = await onlineHandler(
      context as PluginContext,
      { credentials: mockCreds, numResults: 2 },
      'beforeRequestHook'
    );

    expect(result.verdict).toBe(true);
    expect(result.error).toBeNull();
    expect(result.transformed).toBe(true);
    expect(result.data.sources).toHaveLength(2);
    expect(result.transformedData.request.json.messages).toHaveLength(2);
    expect(result.transformedData.request.json.messages[0].role).toBe('system');
    expect(result.transformedData.request.json.messages[0].content).toContain(
      '<web_search_context>'
    );
    expect(result.transformedData.request.json.messages[0].content).toContain(
      'https://tinyfish.ai'
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledOpts] = fetchMock.mock.calls[0];
    expect(calledUrl).toContain('https://api.search.tinyfish.ai/?');
    expect(calledUrl).toContain('query=What+is+TinyFish%3F');
    expect(calledOpts.headers['X-API-Key']).toBe('tf_test_key_123');
  });

  it('should append search results to an existing system message', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => sampleResponse,
    }) as any;

    const context: Partial<PluginContext> = {
      request: {
        text: 'Tell me about TinyFish',
        json: {
          messages: [
            { role: 'system', content: 'You are a helpful assistant.' },
            { role: 'user', content: 'Tell me about TinyFish' },
          ],
        },
      },
      requestType: 'chatComplete',
    };

    const result = await onlineHandler(
      context as PluginContext,
      {
        credentials: mockCreds,
        prefix: '\n---SEARCH---',
        suffix: '\n---END---',
      },
      'beforeRequestHook'
    );

    expect(result.transformed).toBe(true);
    expect(result.transformedData.request.json.messages).toHaveLength(2);
    expect(result.transformedData.request.json.messages[0].content).toContain(
      'You are a helpful assistant.'
    );
    expect(result.transformedData.request.json.messages[0].content).toContain(
      '---SEARCH---'
    );
    expect(result.transformedData.request.json.messages[0].content).toContain(
      '---END---'
    );
  });

  it('should prepend search results to prompt for complete requests and pass filter params', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => sampleResponse,
    });
    global.fetch = fetchMock as any;

    const context: Partial<PluginContext> = {
      request: {
        text: 'Latest AI news',
        json: {
          prompt: 'Latest AI news',
        },
      },
      requestType: 'complete',
    };

    const result = await onlineHandler(
      context as PluginContext,
      {
        credentials: mockCreds,
        location: 'US',
        language: 'en',
        domainType: 'news',
        includeDomains: ['tinyfish.ai', 'docs.tinyfish.ai'],
        excludeDomains: ['example.com'],
        recencyMinutes: 1440,
      },
      'beforeRequestHook'
    );

    expect(result.transformed).toBe(true);
    expect(result.transformedData.request.json.prompt).toContain(
      '<web_search_context>'
    );
    expect(result.transformedData.request.json.prompt).toContain(
      'Latest AI news'
    );

    const [calledUrl] = fetchMock.mock.calls[0];
    expect(calledUrl).toContain('location=US');
    expect(calledUrl).toContain('language=en');
    expect(calledUrl).toContain('domain_type=news');
    expect(calledUrl).toContain(
      'include_domains=tinyfish.ai%2Cdocs.tinyfish.ai'
    );
    expect(calledUrl).toContain('exclude_domains=example.com');
    expect(calledUrl).toContain('recency_minutes=1440');
  });

  it('should handle API errors and empty queries gracefully without blocking requests', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: 'Unauthorized',
      text: async () => 'Invalid API key',
    }) as any;

    const context: Partial<PluginContext> = {
      request: {
        text: 'TinyFish',
        json: {
          messages: [{ role: 'user', content: 'TinyFish' }],
        },
      },
      requestType: 'chatComplete',
    };

    const errResult = await onlineHandler(
      context as PluginContext,
      { credentials: mockCreds },
      'beforeRequestHook'
    );
    expect(errResult.verdict).toBe(true);
    expect(errResult.transformed).toBe(false);

    const emptyContext: Partial<PluginContext> = {
      request: {
        text: '',
        json: {
          messages: [{ role: 'user', content: '' }],
        },
      },
      requestType: 'chatComplete',
    };
    const emptyResult = await onlineHandler(
      emptyContext as PluginContext,
      { credentials: mockCreds },
      'beforeRequestHook'
    );
    expect(emptyResult.verdict).toBe(true);
    expect(emptyResult.transformed).toBe(false);
  });

  it('should skip non-beforeRequestHook events', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;

    const context: Partial<PluginContext> = {
      request: {
        text: 'TinyFish',
        json: {
          messages: [{ role: 'user', content: 'TinyFish' }],
        },
      },
      requestType: 'chatComplete',
    };

    const result = await onlineHandler(
      context as PluginContext,
      { credentials: mockCreds },
      'afterRequestHook'
    );

    expect(result.verdict).toBe(true);
    expect(result.transformed).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
