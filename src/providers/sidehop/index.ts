import { SIDEHOP } from '../../globals';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { ProviderConfigs } from '../types';
import { sidehopAPIConfig } from './api';

const SidehopConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams(
    [],
    { model: 'deepseek-v4.1-flash-1214' },
    { zdr: { param: 'zdr' } }
  ),
  api: sidehopAPIConfig,
  responseTransforms: responseTransformers(SIDEHOP, {
    chatComplete: true,
  }),
};

export default SidehopConfig;
