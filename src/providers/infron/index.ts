import { INFRON } from '../../globals';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import type { ProviderConfigs } from '../types';
import InfronAPIConfig from './api';

const InfronConfig: ProviderConfigs = {
  api: InfronAPIConfig,
  chatComplete: chatCompleteParams([], undefined, {
    model: { param: 'model', required: true },
    // The header selects Infron. The body selects eligible upstream endpoints.
    provider: { param: 'provider' },
  }),
  responseTransforms: responseTransformers(INFRON, { chatComplete: true }),
};

export default InfronConfig;
