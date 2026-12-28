import { SPICYAPI } from '../../globals';
import {
  ErrorResponse,
  ImageGenerateResponse,
  ParameterConfig,
  ProviderConfig,
} from '../types';
import { OpenAIImageGenerateConfig } from '../openai/imageGenerate';
import { OpenAIErrorResponseTransform } from '../openai/utils';

const openAIModelConfig = OpenAIImageGenerateConfig.model as ParameterConfig;

export const SpicyAPIImageGenerateConfig: ProviderConfig = {
  ...OpenAIImageGenerateConfig,
  model: {
    ...openAIModelConfig,
    default: 'bytedance/seedream-5.0-pro/text-to-image',
  },
};

export const SpicyAPIImageGenerateResponseTransform = (
  response: ImageGenerateResponse | ErrorResponse,
  responseStatus: number
): ImageGenerateResponse | ErrorResponse => {
  if (responseStatus !== 200 && 'error' in response) {
    return OpenAIErrorResponseTransform(response, SPICYAPI);
  }

  return {
    ...response,
    provider: SPICYAPI,
  };
};
