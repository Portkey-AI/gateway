import { ProviderAPIConfig } from '../types';

const AICreditsAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.aicredits.in/v1',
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

export default AICreditsAPIConfig;
