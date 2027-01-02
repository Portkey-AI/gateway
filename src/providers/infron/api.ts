import type { ProviderAPIConfig } from '../types';

const InfronAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://llm.onerouter.pro',
  headers: ({ providerOptions }) => ({
    Authorization: `Bearer ${providerOptions.apiKey}`,
  }),
  getEndpoint: ({ fn }) =>
    fn === 'chatComplete' ? '/v1/chat/completions' : '',
};

export default InfronAPIConfig;
