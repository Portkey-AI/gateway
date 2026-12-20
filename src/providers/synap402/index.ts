import { SYNAP402 } from '../../globals';
import {
  chatCompleteParams,
  embedParams,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import Synap402APIConfig from './api';

// Synap402 is OpenAI-compatible (chat, streaming, tool calling, embeddings).
// No default model on purpose: the catalogue changes, and the live list is
// GET https://synap402.com/v1/models (reachable through the proxy route).
const Synap402Config: ProviderConfigs = {
  api: Synap402APIConfig,
  // `model` is required with no default (the base config would send
  // gpt-3.5-turbo, which Synap402 does not serve) - same shape as embedParams.
  chatComplete: chatCompleteParams([], undefined, {
    model: { param: 'model', required: true },
  }),
  embed: embedParams([]),
  responseTransforms: responseTransformers(SYNAP402, {
    chatComplete: true,
    embed: true,
  }),
};

export default Synap402Config;
