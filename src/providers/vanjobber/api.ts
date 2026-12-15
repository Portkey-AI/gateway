import { ProviderAPIConfig } from '../types';

export const VanJobberAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.vanjobber.com/v1',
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
