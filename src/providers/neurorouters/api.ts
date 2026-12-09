import { ProviderAPIConfig } from '../types';

export const NeuroRoutersAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://neurorouters.com/api/v1',
  headers: ({ providerOptions }) => {
    const { apiKey } = providerOptions;
    return { Authorization: `Bearer ${apiKey}` };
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
