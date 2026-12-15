import { VANJOBBER } from '../../globals';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { ProviderConfigs } from '../types';
import { VanJobberAPIConfig } from './api';

export const VanJobberConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], { model: 'glm-5.3-flash' }),
  api: VanJobberAPIConfig,
  responseTransforms: responseTransformers(VANJOBBER, {
    chatComplete: true,
  }),
};

export default VanJobberConfig;
