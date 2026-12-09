import { NEUROROUTERS } from '../../globals';
import {
  chatCompleteParams,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import { NeuroRoutersAPIConfig } from './api';

const NeuroRoutersConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], {
    model: 'google/gemini-2.5-flash-lite',
  }),
  api: NeuroRoutersAPIConfig,
  responseTransforms: responseTransformers(NEUROROUTERS, {
    chatComplete: true,
  }),
};

export default NeuroRoutersConfig;
