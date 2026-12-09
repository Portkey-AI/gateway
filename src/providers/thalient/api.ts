import { ProviderAPIConfig } from '../types';

const ThalientAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.thalientlabs.ai/v1',
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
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

export default ThalientAPIConfig;
