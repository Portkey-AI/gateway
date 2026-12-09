import { ProviderConfigs } from '../types';
import { LOGITS } from '../../globals';
import LogitsAPIConfig from './api';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';

const LogitsConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], {
    model: 'deepseek/deepseek-v4.1-flash',
  }),
  api: LogitsAPIConfig,
  responseTransforms: {
    ...responseTransformers(LOGITS, {
      chatComplete: true,
    }),
  },
};

export default LogitsConfig;
