import { SARVAM } from '../../globals';
import { chatCompleteParams } from '../open-ai-base';
import { ProviderConfig } from '../types';

export const SarvamChatCompleteConfig: ProviderConfig = chatCompleteParams(
  ['functions', 'function_call'],
  { model: 'sarvam-105b' },
  {
    n: { param: 'n', default: 1, min: 1, max: 1 },
    top_k: { param: 'top_k' },
  }
);

interface SarvamStreamChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    delta?: Record<string, unknown>;
    message?: Record<string, unknown>;
    index: number;
    finish_reason: string | null;
    logprobs?: unknown;
  }[];
  usage?: Record<string, unknown>;
  system_fingerprint?: string | null;
}

export const SarvamChatCompleteStreamChunkTransform: (
  responseChunk: string
) => string = (responseChunk) => {
  let chunk = responseChunk.trim();

  if (!chunk) {
    return '';
  }

  if (chunk.startsWith('data:')) {
    chunk = chunk.slice(5).trim();
  }

  if (!chunk) {
    return '';
  }

  if (chunk === '[DONE]') {
    return `data: ${chunk}\n\n`;
  }

  const parsedChunk: SarvamStreamChunk = JSON.parse(chunk);

  return (
    `data: ${JSON.stringify({
      ...parsedChunk,
      provider: SARVAM,
    })}` + '\n\n'
  );
};
