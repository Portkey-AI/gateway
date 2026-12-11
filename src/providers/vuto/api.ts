import { ProviderAPIConfig } from '../types';

export const VutoAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://vuto.ai/v2',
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

export default VutoAPIConfig;
