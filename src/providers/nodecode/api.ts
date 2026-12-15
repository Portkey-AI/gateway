import { ProviderAPIConfig } from '../types';

const NodecodeAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.nodecode.ai/v1',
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

export default NodecodeAPIConfig;
