import { ProviderAPIConfig } from '../types';

const SpicyAPIAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.spicyapi.ai/v1',
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'embed':
        return '/embeddings';
      case 'imageGenerate':
        return '/images/generations';
      case 'createSpeech':
        return '/audio/speech';
      case 'createModelResponse':
        return '/responses';
      default:
        return '';
    }
  },
};

export default SpicyAPIAPIConfig;
