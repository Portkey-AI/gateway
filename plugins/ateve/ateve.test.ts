import { handler } from './online';
import { post } from '../utils';

jest.mock('../utils', () => ({
  ...jest.requireActual('../utils'),
  post: jest.fn(),
}));

const context = {
  requestType: 'chatComplete' as const,
  request: {
    json: { messages: [{ role: 'user', content: 'latest tracing news' }] },
  },
};

describe('Ateve online search plugin', () => {
  beforeEach(() => jest.clearAllMocks());

  it('does not make a request when the hook is disabled', async () => {
    const result = await handler(context, {}, 'afterRequestHook');
    expect(result.transformed).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('adds bounded search sources to the model context without exposing credentials', async () => {
    (post as jest.Mock).mockResolvedValue({
      results: Array.from({ length: 12 }, (_, index) => ({
        title: `Source ${index}`,
        url: `https://example.com/${index}`,
        snippet: `Snippet ${index}`,
      })),
    });
    const result = await handler(
      context,
      { credentials: { apiKey: 'private-key' }, maxResults: 12 },
      'beforeRequestHook'
    );

    expect(post).toHaveBeenCalledWith(
      'https://api.ateve.ai/v1/search',
      { query: 'latest tracing news', max_results: 10 },
      expect.objectContaining({
        headers: { Authorization: 'Bearer private-key' },
      }),
      10000
    );
    const content = result.transformedData.request.json.messages[0].content;
    expect(result.transformed).toBe(true);
    expect(content).toContain('Source 0');
    expect(content).toContain('https://example.com/9');
    expect(content).not.toContain('https://example.com/10');
    expect(content).not.toContain('private-key');
  });
});
