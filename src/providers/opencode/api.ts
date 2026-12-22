import { ProviderAPIConfig } from '../types';

const OPENCODE_BASE_URL = 'https://opencode.ai/inference/openai/v1';

const OpencodeAPIConfig: ProviderAPIConfig = {
  getBaseURL: () => OPENCODE_BASE_URL,
  headers: ({ providerOptions, fn, c }) => {
    const headersObj: Record<string, string> = {
      Authorization: `Bearer ${providerOptions.apiKey}`,
    };

    if (fn === 'createTranscription') {
      headersObj['Content-Type'] = 'multipart/form-data';
    }

    const sessionId = c?.req?.header('x-opencode-session');
    if (sessionId) {
      headersObj['x-opencode-session'] = sessionId;
    }

    return headersObj;
  },
  getEndpoint: ({ fn }) => {
    switch (fn) {
      case 'chatComplete':
        return '/chat/completions';
      case 'embed':
        return '/embeddings';
      case 'createModelResponse':
        return '/responses';
      case 'createTranscription':
        return '/audio/transcriptions';
      case 'createSpeech':
        return '/audio/speech';
      default:
        return '';
    }
  },
};

export default OpencodeAPIConfig;
