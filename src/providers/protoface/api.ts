import { ProviderAPIConfig } from '../types';

export const protofaceAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://llm.protoface.com/v1',
  headers({ providerOptions }) {
    return { Authorization: `Bearer ${providerOptions.apiKey}` };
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
