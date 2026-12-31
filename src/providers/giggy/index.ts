import { ProviderConfigs } from '../types';
import GiggyAPIConfig from './api';
import {
  GiggyCreateSpeechConfig,
  GiggyCreateSpeechResponseTransform,
} from './createSpeech';
import { GiggyCreateTranscriptionResponseTransform } from './createTranscription';

const GiggyConfig: ProviderConfigs = {
  api: GiggyAPIConfig,
  createSpeech: GiggyCreateSpeechConfig,
  createTranscription: {},
  responseTransforms: {
    createSpeech: GiggyCreateSpeechResponseTransform,
    createTranscription: GiggyCreateTranscriptionResponseTransform,
  },
};

export default GiggyConfig;
