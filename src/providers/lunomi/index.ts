import { LUNOMI } from '../../globals';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { ProviderConfigs } from '../types';
import LunomiAPIConfig from './api';
import { LunomiChatCompleteStreamChunkTransform } from './chatComplete';

const LunomiConfig: ProviderConfigs = {
  api: LunomiAPIConfig,
  chatComplete: chatCompleteParams([]),
  responseTransforms: {
    ...responseTransformers(LUNOMI, {
      chatComplete: true,
    }),
    'stream-chatComplete': LunomiChatCompleteStreamChunkTransform,
  },
};

export default LunomiConfig;
