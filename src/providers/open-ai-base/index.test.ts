import { chatCompleteParams, createModelResponseParams } from './index';
import { OpenAICreateModelResponseConfig } from './createModelResponse';
import { OpenAIChatCompleteConfig } from '../openai/chatComplete';
import OpenAIConfig from '../openai';
import ZAIConfig from '../z-ai';
import GroqConfig from '../groq';
import AIBadgrConfig from '../aibadgr';
import ModalConfig from '../modal';
import { ParameterConfig, ProviderConfig } from '../types';

jest.mock('../index', () => ({}));
import { transformUsingProviderConfig } from '../../services/transformToProviderRequest';

describe('open-ai-base config isolation', () => {
  it('does not mutate OpenAIChatCompleteConfig when building provider configs', () => {
    const first = chatCompleteParams([], {
      model: 'custom-model-a',
      temperature: 0.2,
    });
    const second = chatCompleteParams([]);

    expect((OpenAIChatCompleteConfig.model as ParameterConfig).default).toBe(
      'gpt-5.6-terra'
    );
    expect(
      (OpenAIChatCompleteConfig.temperature as ParameterConfig).default
    ).toBe(1);
    expect((first.model as ParameterConfig).default).toBe('custom-model-a');
    expect((first.temperature as ParameterConfig).default).toBe(0.2);
    expect((second.model as ParameterConfig).default).toBe('gpt-5.6-terra');
    expect((second.temperature as ParameterConfig).default).toBe(1);
    expect(first.model).not.toBe(OpenAIChatCompleteConfig.model);
    expect(second.model).not.toBe(OpenAIChatCompleteConfig.model);
  });

  it('keeps OpenAI and non-overriding providers isolated from z-ai model default', () => {
    expect(
      ((OpenAIConfig.chatComplete as ProviderConfig).model as ParameterConfig)
        .default
    ).toBe('gpt-5.6-terra');
    expect(
      ((AIBadgrConfig.chatComplete as ProviderConfig).model as ParameterConfig)
        .default
    ).toBe('gpt-5.6-terra');
    expect(
      ((ModalConfig.chatComplete as ProviderConfig).model as ParameterConfig)
        .default
    ).toBe('gpt-5.6-terra');
    expect(
      ((GroqConfig.chatComplete as ProviderConfig).model as ParameterConfig)
        .default
    ).toBe('gpt-5.6-terra');
    expect(
      ((ZAIConfig.chatComplete as ProviderConfig).model as ParameterConfig)
        .default
    ).toBe('glm-4.6');
  });

  it('resolves provider-specific default models when model is omitted from request', () => {
    const openAITransformed = transformUsingProviderConfig(
      OpenAIConfig.chatComplete as ProviderConfig,
      { messages: [{ role: 'user', content: 'hi' }] },
      { provider: 'openai' }
    );
    const zaiTransformed = transformUsingProviderConfig(
      ZAIConfig.chatComplete as ProviderConfig,
      { messages: [{ role: 'user', content: 'hi' }] },
      { provider: 'z-ai' }
    );
    const aibadgrTransformed = transformUsingProviderConfig(
      AIBadgrConfig.chatComplete as ProviderConfig,
      { messages: [{ role: 'user', content: 'hi' }] },
      { provider: 'aibadgr' }
    );

    expect(openAITransformed.model).toBe('gpt-5.6-terra');
    expect(zaiTransformed.model).toBe('glm-4.6');
    expect(aibadgrTransformed.model).toBe('gpt-5.6-terra');
  });

  it('clones parameter entries in createModelResponseParams', () => {
    const custom = createModelResponseParams(['store']);
    expect(custom.store).toBeUndefined();
    expect(custom.model).not.toBe(OpenAICreateModelResponseConfig.model);
    expect(OpenAICreateModelResponseConfig.store).toBeDefined();
  });
});
