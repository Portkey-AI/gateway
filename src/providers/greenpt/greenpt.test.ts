import { GREENPT, VALID_PROVIDERS } from '../../globals';
import { OpenAIChatCompleteConfig } from '../openai/chatComplete';
import GreenPTConfig from './index';
import GreenPTAPIConfig from './api';

describe('GreenPT provider', () => {
  it('keeps the GreenPT defaults isolated from other providers', () => {
    expect(GreenPTConfig.chatComplete.model.default).toBe(
      'deepseek-v4.1-flash-1214'
    );
    expect(GreenPTConfig.chatComplete.model).not.toBe(
      OpenAIChatCompleteConfig.model
    );
    expect(GreenPTConfig.embed.model.default).toBe('green-embedding');
  });

  it('registers its OpenAI-compatible endpoints', () => {
    expect(VALID_PROVIDERS).toContain(GREENPT);
    expect(GreenPTAPIConfig.getBaseURL({} as never)).toBe(
      'https://api.greenpt.ai/v1'
    );
    expect(GreenPTAPIConfig.getEndpoint({ fn: 'chatComplete' } as never)).toBe(
      '/chat/completions'
    );
    expect(GreenPTAPIConfig.getEndpoint({ fn: 'embed' } as never)).toBe(
      '/embeddings'
    );
  });
});
