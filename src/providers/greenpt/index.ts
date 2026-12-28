import { GREENPT } from '../../globals';
import {
  chatCompleteParams,
  embedParams,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import GreenPTAPIConfig from './api';

const GreenPTConfig: ProviderConfigs = {
  chatComplete: chatCompleteParams([], { model: 'deepseek-v4.1-flash-1214' }),
  embed: embedParams([], { model: 'green-embedding' }),
  api: GreenPTAPIConfig,
  responseTransforms: responseTransformers(GREENPT, {
    chatComplete: true,
    embed: true,
  }),
};

export default GreenPTConfig;
