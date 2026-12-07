import { ProviderAPIConfig } from '../types';

const LunomiAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.lunomi.io/v1',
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

export default LunomiAPIConfig;
