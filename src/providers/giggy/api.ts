import { ProviderAPIConfig } from '../types';

const GiggyAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.giggy.ai/v1',
  headers: ({ providerOptions, fn }) => {
    const headersObj: Record<string, string> = {};
    if (fn === 'createTranscription') {
      headersObj['xi-api-key'] = `${providerOptions.apiKey}`;
      headersObj['Content-Type'] = 'multipart/form-data';
    } else {
      headersObj['Authorization'] = `Bearer ${providerOptions.apiKey}`;
    }
    return headersObj;
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'createSpeech':
        return '/audio/speech';
      case 'createTranscription':
        return '/audio/transcriptions';
      default:
        return '';
    }
  },
};

export default GiggyAPIConfig;
