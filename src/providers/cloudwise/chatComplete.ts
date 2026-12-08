import { CLOUDWISE } from '../../globals';
import { ProviderConfig } from '../types';
import { OpenAIChatCompleteConfig } from '../openai/chatComplete';

export const CloudWiseChatCompleteConfig: ProviderConfig = {
  ...OpenAIChatCompleteConfig,
};

interface CloudWiseStreamChunk {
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

export const CloudWiseChatCompleteStreamChunkTransform: (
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

  try {
    const parsedChunk: CloudWiseStreamChunk = JSON.parse(chunk);

    if (!parsedChunk?.choices?.length) {
      return `data: ${chunk}\n\n`;
    }

    return (
      `data: ${JSON.stringify({
        ...parsedChunk,
        provider: CLOUDWISE,
      })}` + '\n\n'
    );
  } catch (error) {
    const globalConsole = (globalThis as Record<string, any>).console;
    if (typeof globalConsole?.error === 'function') {
      globalConsole.error('Error parsing CloudWise stream chunk:', error);
    }
    return `data: ${chunk}\n\n`;
  }
};
