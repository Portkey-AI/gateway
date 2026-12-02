import { ProviderAPIConfig } from '../types';

export const GoogleApiConfig: ProviderAPIConfig = {
  getBaseURL: () => 'https://generativelanguage.googleapis.com',
  headers: () => {
    return { 'Content-Type': 'application/json' };
  },
  getEndpoint: ({ fn, providerOptions, gatewayRequestBodyJSON }) => {
    let routeVersion = 'v1beta';
    let mappedFn = fn;
    const { model, stream } = gatewayRequestBodyJSON;
    if (model?.includes('gemini-2.0-flash-thinking-exp')) {
      routeVersion = 'v1alpha';
    }
    const { apiKey } = providerOptions;
    if (stream && fn === 'chatComplete') {
      return `/${routeVersion}/models/${model}:streamGenerateContent?key=${apiKey}`;
    }
    switch (mappedFn) {
      case 'chatComplete': {
        return `/${routeVersion}/models/${model}:generateContent?key=${apiKey}`;
      }
      case 'embed': {
        return `/${routeVersion}/models/${model}:embedContent?key=${apiKey}`;
      }
      case 'realtime': {
        // Gemini Live API: one WebSocket per session; the model is named in the client's setup message.
        // An ephemeral token (auth_tokens/…, minted server-side for one session, e.g. for a browser client)
        // goes to the constrained endpoint, as the Live API expects it.
        if (apiKey?.startsWith('auth_tokens/')) {
          return `/ws/google.ai.generativelanguage.${routeVersion}.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(apiKey)}`;
        }
        return `/ws/google.ai.generativelanguage.${routeVersion}.GenerativeService.BidiGenerateContent?key=${apiKey}`;
      }
      default:
        return '';
    }
  },
};

export default GoogleApiConfig;
