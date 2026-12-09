import { ProviderAPIConfig } from '../types';

const LogitsAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.logits.com/v1',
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

export default LogitsAPIConfig;
