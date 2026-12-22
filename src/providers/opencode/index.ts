import { OPENCODE } from '../../globals';
import {
  chatCompleteParams,
  createModelResponseParams,
  createSpeechParams,
  embedParams,
  OpenAICreateModelResponseTransformer,
  responseTransformers,
} from '../open-ai-base';
import { ProviderConfigs } from '../types';
import OpencodeAPIConfig from './api';
import { OpencodeChatCompleteStreamChunkTransform } from './chatComplete';
import { OpencodeCreateSpeechResponseTransform } from './createSpeech';
import { OpencodeCreateTranscriptionResponseTransform } from './createTranscription';

const OpencodeConfig: ProviderConfigs = {
  api: OpencodeAPIConfig,
  chatComplete: chatCompleteParams([]),
  embed: embedParams([]),
  createTranscription: {},
  // OpenCode speech returns binary audio only; stream_format (SSE) is intentionally not mapped.
  createSpeech: createSpeechParams([], undefined, {
    instructions: {
      param: 'instructions',
      required: false,
    },
  }),
  createModelResponse: createModelResponseParams([]),
  responseTransforms: {
    ...responseTransformers(OPENCODE, {
      chatComplete: true,
      embed: true,
    }),
    'stream-chatComplete': OpencodeChatCompleteStreamChunkTransform,
    createSpeech: OpencodeCreateSpeechResponseTransform,
    createTranscription: OpencodeCreateTranscriptionResponseTransform,
    createModelResponse: OpenAICreateModelResponseTransformer(OPENCODE),
  },
};

export default OpencodeConfig;
