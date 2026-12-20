import { ProviderAPIConfig } from '../types';

const DEFAULT_SAFESLICE_BASE_URL = 'https://api.vitalfew.dev/v1';

const SafeSliceAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => DEFAULT_SAFESLICE_BASE_URL,
  headers: ({ providerOptions }) => {
    const apiKey = providerOptions.apiKey?.trim();
    if (!apiKey) {
      return {};
    }
    return {
      Authorization: `Bearer ${apiKey}`,
    };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'rerank':
        return '/rerank';
      default:
        return '';
    }
  },
  getProxyEndpoint: ({ reqPath, reqQuery }) => {
    const normalizedPath = reqPath.replace(/^\/v1(?=\/|$)/, '');
    return `${normalizedPath}${reqQuery}`;
  },
};

export default SafeSliceAPIConfig;
