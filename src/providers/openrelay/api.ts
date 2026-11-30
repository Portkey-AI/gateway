import { ProviderAPIConfig } from '../types';

const OpenRelayAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://inference.openrelay.inc/v1',
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'embed':
        return '/embeddings';
      default:
        return '';
    }
  },
};

export default OpenRelayAPIConfig;
