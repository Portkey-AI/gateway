import { ProviderConfigs } from '../types';
import AICreditsAPIConfig from './api';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { AICREDITS } from '../../globals';

const AICreditsConfig: ProviderConfigs = {
  api: AICreditsAPIConfig,
  chatComplete: chatCompleteParams([], {
    model: 'anthropic/claude-sonnet-5.5',
  }),
  responseTransforms: {
    ...responseTransformers(AICREDITS, {
      chatComplete: true,
    }),
  },
};

export default AICreditsConfig;
