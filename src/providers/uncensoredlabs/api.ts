import { ProviderAPIConfig } from '../types';

const DEFAULT_UNCENSOREDLABS_BASE_URL = 'https://uncensoredlabs.dev/v1';

const UncensoredLabsAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => DEFAULT_UNCENSOREDLABS_BASE_URL,
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'messages':
        return '/messages';
      case 'createModelResponse':
        return '/responses';
      default:
        return '';
    }
  },
};

export default UncensoredLabsAPIConfig;
