import { UNCENSOREDLABS } from '../../globals';
import { responseTransformers } from '../open-ai-base';
import UncensoredLabsAPIConfig from './api';
import {
  UncensoredLabsChatCompleteConfig,
  UncensoredLabsChatCompleteStreamChunkTransform,
} from './chatComplete';

const UncensoredLabsConfig = {
  api: UncensoredLabsAPIConfig,
  chatComplete: UncensoredLabsChatCompleteConfig,
  responseTransforms: {
    ...responseTransformers(UNCENSOREDLABS, {
      chatComplete: true,
    }),
    'stream-chatComplete': UncensoredLabsChatCompleteStreamChunkTransform,
  },
};

export default UncensoredLabsConfig;
