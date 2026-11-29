import { ProviderConfigs } from '../types';
import CaymanAIAPIConfig from './api';
import {
  OpenAIChatCompleteConfig,
  OpenAIChatCompleteResponseTransform,
} from '../openai/chatComplete';

const CaymanAIConfig: ProviderConfigs = {
  api: CaymanAIAPIConfig,
  chatComplete: OpenAIChatCompleteConfig,
  responseTransforms: {
    chatComplete: OpenAIChatCompleteResponseTransform,
  },
};

export default CaymanAIConfig;
