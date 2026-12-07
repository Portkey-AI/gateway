import { ProviderAPIConfig } from '../types';

export const outrcoreAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.outrcore.com/v1',
  headers({ providerOptions }) {
    const { apiKey } = providerOptions;
    return {
      Authorization: `Bearer ${apiKey}`,
      'X-OutrCore-ZDR': 'strict',
    };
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
