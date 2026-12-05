import { ProviderAPIConfig } from '../types';

const GmiCloudAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://api.gmi-serving.com/v1',
  headers: ({ providerOptions }) => {
    return { Authorization: `Bearer ${providerOptions.apiKey}` };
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

export default GmiCloudAPIConfig;
