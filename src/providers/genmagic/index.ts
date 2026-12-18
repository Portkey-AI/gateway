import { ProviderConfigs } from '../types';
import GenMagicAPIConfig from './api';
import { GenMagicChatCompleteStreamChunkTransform } from './chatComplete';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { GENMAGIC } from '../../globals';

const GenMagicConfig: ProviderConfigs = {
  api: GenMagicAPIConfig,
  chatComplete: chatCompleteParams([]),
  responseTransforms: {
    ...responseTransformers(GENMAGIC, {
      chatComplete: true,
    }),
    'stream-chatComplete': GenMagicChatCompleteStreamChunkTransform,
  },
};

export default GenMagicConfig;
