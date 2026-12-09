import { ProviderConfigs } from '../types';
import ThalientAPIConfig from './api';
import { ThalientChatCompleteStreamChunkTransform } from './chatComplete';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { THALIENT } from '../../globals';

const ThalientConfig: ProviderConfigs = {
  api: ThalientAPIConfig,
  chatComplete: chatCompleteParams([], {
    model: 'thalient/wes-max',
  }),
  responseTransforms: {
    ...responseTransformers(THALIENT, {
      chatComplete: true,
    }),
    'stream-chatComplete': ThalientChatCompleteStreamChunkTransform,
  },
};

export default ThalientConfig;
