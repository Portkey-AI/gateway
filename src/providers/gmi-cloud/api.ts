import { ProviderAPIConfig } from '../types';

const GmiCloudAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.gmi-serving.com/v1',
  headers: ({ providerOptions }) => {
    return { Authorization: `Bearer ${providerOptions.apiKey}` };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'createModelResponse':
        return '/responses';
      default:
        return '';
    }
  },
};

export default GmiCloudAPIConfig;
