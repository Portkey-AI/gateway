import { Options } from '../../types/requestBody';
import { ParameterConfig } from '../types';
import { OpenAICreateSpeechConfig } from './createSpeech';
import { OpenAIImageGenerateConfig } from './imageGenerate';

const options = {} as Options;
const modelConfig = (config: Record<string, any>) =>
  config.model as ParameterConfig;

describe('OpenAI deprecated model defaults', () => {
  it.each([
    ['image generation', OpenAIImageGenerateConfig],
    ['speech generation', OpenAICreateSpeechConfig],
  ])('%s requires an explicit model', (_operation, config) => {
    const model = modelConfig(config);
    expect(() => model.default({}, options)).toThrow(
      'requires an explicit model'
    );
    expect(() =>
      model.transform?.({ model: 'portkey-default' }, options)
    ).toThrow('requires an explicit model');
  });

  it('preserves explicit image and speech model selections', () => {
    expect(
      modelConfig(OpenAIImageGenerateConfig).transform?.(
        { model: 'gpt-image-1.5' },
        options
      )
    ).toBe('gpt-image-1.5');
    expect(
      modelConfig(OpenAICreateSpeechConfig).transform?.(
        { model: 'gpt-4o-mini-tts' },
        options
      )
    ).toBe('gpt-4o-mini-tts');
  });
});
