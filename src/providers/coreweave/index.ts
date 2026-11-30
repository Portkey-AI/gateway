import { COREWEAVE } from '../../globals';
import { responseTransformers } from '../open-ai-base';
import { OpenAIChatCompleteConfig } from '../openai/chatComplete';
import { ProviderConfigs } from '../types';
import CoreWeaveAPIConfig from './api';

const CoreWeaveConfig: ProviderConfigs = {
  api: CoreWeaveAPIConfig,
  chatComplete: {
    ...OpenAIChatCompleteConfig,
    model: { param: 'model', required: true },
  },
  responseTransforms: responseTransformers(COREWEAVE, { chatComplete: true }),
};

export default CoreWeaveConfig;
