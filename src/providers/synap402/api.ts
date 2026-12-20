import { ProviderAPIConfig } from '../types';

const SYNAP402_BASE_URL = 'https://synap402.com/v1';

const Synap402APIConfig: ProviderAPIConfig = {
  getBaseURL: () => SYNAP402_BASE_URL,
  headers: ({ providerOptions }) => {
    return { Authorization: `Bearer ${providerOptions.apiKey}` };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
      case 'stream-chatComplete':
        return '/chat/completions';
      case 'embed':
        return '/embeddings';
      default:
        return '';
    }
  },
};

export default Synap402APIConfig;
