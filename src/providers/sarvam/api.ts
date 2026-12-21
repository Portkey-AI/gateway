import { ProviderAPIConfig } from '../types';

const DEFAULT_SARVAM_BASE_URL = 'https://api.sarvam.ai/v2';

const isSarvamHost = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'api.sarvam.ai' || url.hostname.endsWith('.sarvam.ai'))
    );
  } catch {
    return false;
  }
};

const SarvamAPIConfig: ProviderAPIConfig = {
  getBaseURL: ({ providerOptions }) => {
    const customHost = providerOptions.customHost;
    if (!customHost) return DEFAULT_SARVAM_BASE_URL;
    if (!isSarvamHost(customHost)) {
      throw new Error('Sarvam custom host must be an https://*.sarvam.ai URL');
    }
    return customHost;
  },
  headers: ({ providerOptions }) => {
    return {
      Authorization: `Bearer ${providerOptions.apiKey}`,
      'User-Agent': 'Portkey Gateway/1.0',
    };
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'createModelResponse':
        return '/responses';
      default:
        return '';
    }
  },
};

export default SarvamAPIConfig;
