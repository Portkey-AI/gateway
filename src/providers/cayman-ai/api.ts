import { ProviderAPIConfig } from '../types';

const CAYMAN_AI_API_URL = 'https://coinop.publicvm.com/llm/v1';

const CaymanAIAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => CAYMAN_AI_API_URL,
  headers: ({ providerOptions }) => ({
    Authorization: `Bearer ${providerOptions.apiKey}`,
  }),
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      default:
        return '';
    }
  },
};

export default CaymanAIAPIConfig;
