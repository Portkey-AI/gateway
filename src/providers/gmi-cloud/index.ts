import { GMI_CLOUD } from '../../globals';
import {
  chatCompleteParams,
  createModelResponseParams,
  OpenAICreateModelResponseTransformer,
  OpenAIDeleteModelResponseTransformer,
  OpenAIGetModelResponseTransformer,
  OpenAIListInputItemsResponseTransformer,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import GmiCloudAPIConfig from './api';

const GmiCloudConfig: ProviderConfigs = {
  api: GmiCloudAPIConfig,
  chatComplete: chatCompleteParams([], {
    model: 'Qwen/Qwen3.8-Flash',
  }),
  createModelResponse: createModelResponseParams([]),
  getModelResponse: {},
  deleteModelResponse: {},
  listModelsResponse: {},
  responseTransforms: {
    ...responseTransformers(GMI_CLOUD, {
      chatComplete: true,
    }),
    createModelResponse: OpenAICreateModelResponseTransformer(GMI_CLOUD),
    getModelResponse: OpenAIGetModelResponseTransformer(GMI_CLOUD),
    deleteModelResponse: OpenAIDeleteModelResponseTransformer(GMI_CLOUD),
    listModelsResponse: OpenAIListInputItemsResponseTransformer(GMI_CLOUD),
  },
};

export default GmiCloudConfig;
