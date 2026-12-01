import { OPENRELAY } from '../../globals';
import {
  chatCompleteParams,
  embedParams,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import OpenRelayAPIConfig from './api';
import { OpenRelayChatCompleteExtraParams } from './chatComplete';

const OpenRelayConfig: ProviderConfigs = {
  api: OpenRelayAPIConfig,
  chatComplete: chatCompleteParams(
    [],
    { model: 'openrelay/glm-5.3-flash' },
    OpenRelayChatCompleteExtraParams
  ),
  embed: embedParams([], { model: 'openrelay/bge-m3' }),
  responseTransforms: responseTransformers(OPENRELAY, {
    chatComplete: true,
    embed: true,
  }),
};

export default OpenRelayConfig;
