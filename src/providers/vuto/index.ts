import { VUTO } from '../../globals';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { ProviderConfigs } from '../types';
import VutoAPIConfig from './api';

export const VutoConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([
    'frequency_penalty',
    'logit_bias',
    'logprobs',
    'presence_penalty',
    'service_tier',
    'top_logprobs',
  ]),
  api: VutoAPIConfig,
  responseTransforms: responseTransformers(VUTO, {
    chatComplete: true,
  }),
};

export default VutoConfig;
