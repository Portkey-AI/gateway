import { ProviderAPIConfig } from '../types';

const WowRouterAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.wowrouter.org/v1',
  headers: ({ providerOptions }) => {
    const headersObj: Record<string, string> = {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
    return headersObj;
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

export default WowRouterAPIConfig;
