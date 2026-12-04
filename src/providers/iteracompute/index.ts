import { ITERACOMPUTE } from '../../globals';
import {
  createModelResponseParams,
  OpenAICreateModelResponseTransformer,
  OpenAIDeleteModelResponseTransformer,
  OpenAIGetModelResponseTransformer,
  OpenAIListInputItemsResponseTransformer,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import IteraComputeAPIConfig from './api';
import {
  IteraComputeChatCompleteConfig,
  IteraComputeChatCompleteStreamChunkTransform,
} from './chatComplete';

const IteraComputeConfig: ProviderConfigs = {
  api: IteraComputeAPIConfig,
  chatComplete: IteraComputeChatCompleteConfig,
  createModelResponse: createModelResponseParams([]),
  getModelResponse: {},
  deleteModelResponse: {},
  listModelsResponse: {},
  responseTransforms: {
    ...responseTransformers(ITERACOMPUTE, {
      chatComplete: true,
    }),
    'stream-chatComplete': IteraComputeChatCompleteStreamChunkTransform,
    createModelResponse: OpenAICreateModelResponseTransformer(ITERACOMPUTE),
    getModelResponse: OpenAIGetModelResponseTransformer(ITERACOMPUTE),
    deleteModelResponse: OpenAIDeleteModelResponseTransformer(ITERACOMPUTE),
    listModelsResponse: OpenAIListInputItemsResponseTransformer(ITERACOMPUTE),
  },
};

export default IteraComputeConfig;
