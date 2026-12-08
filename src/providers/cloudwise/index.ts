import { ProviderConfigs } from '../types';
import CloudWiseAPIConfig from './api';
import {
  CloudWiseChatCompleteConfig,
  CloudWiseChatCompleteStreamChunkTransform,
} from './chatComplete';

const CloudWiseConfig: ProviderConfigs = {
  api: CloudWiseAPIConfig,
  chatComplete: CloudWiseChatCompleteConfig,
  responseTransforms: {
    'stream-chatComplete': CloudWiseChatCompleteStreamChunkTransform,
  },
};

export default CloudWiseConfig;
