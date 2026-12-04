import { ProviderAPIConfig } from '../types';

const DEFAULT_ITERACOMPUTE_BASE_URL = 'https://api.iteracompute.com/v1';

const IteraComputeAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => DEFAULT_ITERACOMPUTE_BASE_URL,
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };
  },
  getEndpoint: ({ fn, gatewayRequestURL }) => {
    const basePath = gatewayRequestURL?.split('/v1')?.[1];
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'createModelResponse':
        return '/responses';
      case 'getModelResponse':
      case 'deleteModelResponse':
      case 'listResponseInputItems':
        return basePath || '';
      default:
        return '';
    }
  },
};

export default IteraComputeAPIConfig;
