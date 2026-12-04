import { ITERACOMPUTE } from '../../globals';
import { OpenAIChatCompleteConfig } from '../openai/chatComplete';
import { ParameterConfig, ProviderConfig } from '../types';

const iteraComputeModelConfig =
  OpenAIChatCompleteConfig.model as ParameterConfig;

export const IteraComputeChatCompleteConfig: ProviderConfig = {
  ...OpenAIChatCompleteConfig,
  model: {
    ...iteraComputeModelConfig,
    default: 'Auto',
  },
};

interface IteraComputeStreamChunk {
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

export const IteraComputeChatCompleteStreamChunkTransform = (
  responseChunk: string
): string => {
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

  try {
    const parsedChunk: IteraComputeStreamChunk = JSON.parse(chunk);
    if (!parsedChunk?.choices?.length) {
      return `data: ${chunk}\n\n`;
    }
    return `data: ${JSON.stringify({
      ...parsedChunk,
      provider: ITERACOMPUTE,
    })}\n\n`;
  } catch {
    return `data: ${chunk}\n\n`;
  }
};
