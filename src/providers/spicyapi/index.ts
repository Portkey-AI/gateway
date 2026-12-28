import { SPICYAPI } from '../../globals';
import {
  chatCompleteParams,
  createModelResponseParams,
  createSpeechParams,
  embedParams,
  OpenAICreateModelResponseTransformer,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import SpicyAPIAPIConfig from './api';
import { SpicyAPIChatCompleteStreamChunkTransform } from './chatComplete';
import {
  SpicyAPIImageGenerateConfig,
  SpicyAPIImageGenerateResponseTransform,
} from './imageGenerate';

const SpicyAPIConfig: ProviderConfigs = {
  api: SpicyAPIAPIConfig,
  chatComplete: chatCompleteParams([]),
  embed: embedParams([]),
  imageGenerate: SpicyAPIImageGenerateConfig,
  createSpeech: createSpeechParams([]),
  createModelResponse: createModelResponseParams([]),
  listModelsResponse: {},
  responseTransforms: {
    ...responseTransformers(SPICYAPI, {
      chatComplete: true,
      embed: true,
      createSpeech: true,
    }),
    'stream-chatComplete': SpicyAPIChatCompleteStreamChunkTransform,
    imageGenerate: SpicyAPIImageGenerateResponseTransform,
    createModelResponse: OpenAICreateModelResponseTransformer(SPICYAPI),
  },
};

export default SpicyAPIConfig;
