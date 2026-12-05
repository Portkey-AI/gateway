import { GMI_CLOUD } from '../../globals';
import {
  chatCompleteParams,
  createModelResponseParams,
  OpenAICreateModelResponseTransformer,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import GmiCloudAPIConfig from './api';

const GmiCloudConfig: ProviderConfigs = {
  api: GmiCloudAPIConfig,
  chatComplete: chatCompleteParams([]),
  createModelResponse: createModelResponseParams([]),
  getModelResponse: {},
  listModelsResponse: {},
  responseTransforms: {
    ...responseTransformers(GMI_CLOUD, {
      chatComplete: true,
    }),
    createModelResponse: OpenAICreateModelResponseTransformer(GMI_CLOUD),
  },
};

export default GmiCloudConfig;
