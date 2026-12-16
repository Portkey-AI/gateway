import { NEXTBIT } from '../../globals';
import {
  chatCompleteParams,
  completeParams,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import { nextBitAPIConfig } from './api';

export const NextBitConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], { model: 'gemma4:26b-a4b' }),
  complete: completeParams([], { model: 'gemma4:26b-a4b' }),
  api: nextBitAPIConfig,
  responseTransforms: responseTransformers(NEXTBIT, {
    chatComplete: true,
    complete: true,
  }),
};
