import { ProviderAPIConfig } from '../types';

const GenMagicAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://genmagic.co/api/v1',
  headers: ({ providerOptions }) => {
    return { Authorization: `Bearer ${providerOptions.apiKey}` };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      default:
        return '';
    }
  },
};

export default GenMagicAPIConfig;
