import { ProviderAPIConfig } from '../types';

const CLOUDWISE_BASE_URL = 'https://api-us.cloudwise.ai/api/v1';

const CloudWiseAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => CLOUDWISE_BASE_URL,
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
      case 'stream-chatComplete':
        return '/chat/completions';
      default:
        return '';
    }
  },
};

export default CloudWiseAPIConfig;
