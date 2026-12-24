import { PROTOFACE } from '../../globals';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { ProviderConfigs } from '../types';
import { protofaceAPIConfig } from './api';

export const ProtofaceConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], {
    model: 'deepseek/deepseek-v4.1-flash-1214',
  }),
  api: protofaceAPIConfig,
  responseTransforms: responseTransformers(PROTOFACE, { chatComplete: true }),
};
