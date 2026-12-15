import { ProviderConfigs } from '../types';
import NodecodeAPIConfig from './api';
import { chatCompleteParams, responseTransformers } from '../open-ai-base';
import { NODECODE } from '../../globals';

const NodecodeConfig: ProviderConfigs = {
  api: NodecodeAPIConfig,
  chatComplete: chatCompleteParams([], {
    model: 'nodecode-cyber-v1',
  }),
  responseTransforms: {
    ...responseTransformers(NODECODE, {
      chatComplete: true,
    }),
  },
};

export default NodecodeConfig;
