import { OUTRCORE } from '../../globals';
import {
  chatCompleteParams,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import { outrcoreAPIConfig } from './api';

export const OutrCoreConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], {
    model: 'qwen/qwen3.8-27b',
  }),
  api: outrcoreAPIConfig,
  responseTransforms: responseTransformers(OUTRCORE, {
    chatComplete: true,
  }),
};
