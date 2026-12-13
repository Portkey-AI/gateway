import { ProviderConfigs } from '../types';
import WowRouterAPIConfig from './api';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { WOWROUTER } from '../../globals';

const WowRouterConfig: ProviderConfigs = {
  api: WowRouterAPIConfig,
  chatComplete: chatCompleteParams([], {
    model: 'deepseek/deepseek-v4.1-flash-free',
  }),
  responseTransforms: {
    ...responseTransformers(WOWROUTER, {
      chatComplete: true,
    }),
  },
};

export default WowRouterConfig;
