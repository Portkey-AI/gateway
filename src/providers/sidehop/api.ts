import { ProviderAPIConfig } from '../types';

export const sidehopAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.sidehop.com/v1',
  headers({ providerOptions }) {
    const { apiKey } = providerOptions;
    return { Authorization: `Bearer ${apiKey}` };
  },
  getEndpoint({ fn }) {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      default:
        return '';
    }
  },
};
