import { SPICYAPI } from '../../globals';

interface SpicyAPIStreamChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices?: {
    index: number;
    delta?: Record<string, unknown>;
    finish_reason: string | null;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    [key: string]: unknown;
  } | null;
}

export const SpicyAPIChatCompleteStreamChunkTransform = (
  responseChunk: string
): string => {
  let chunk = responseChunk.trim();

  if (!chunk || chunk.startsWith(':')) {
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

  const parsedChunk: SpicyAPIStreamChunk = JSON.parse(chunk);

  return (
    `data: ${JSON.stringify({
      id: parsedChunk.id,
      object: parsedChunk.object,
      created: parsedChunk.created,
      model: parsedChunk.model,
      provider: SPICYAPI,
      choices: Array.isArray(parsedChunk.choices)
        ? parsedChunk.choices.map((choice) => ({
            index: choice.index,
            delta: choice.delta ?? {},
            finish_reason: choice.finish_reason,
          }))
        : [],
      ...(parsedChunk.usage !== undefined ? { usage: parsedChunk.usage } : {}),
    })}` + '\n\n'
  );
};
