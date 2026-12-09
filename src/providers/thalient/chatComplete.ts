import { THALIENT } from '../../globals';

interface ThalientStreamChunk {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: {
    index: number;
    delta: {
      role?: string;
      content?: string;
    };
    logprobs?: unknown;
    finish_reason: string | null;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export const ThalientChatCompleteStreamChunkTransform = (
  responseChunk: string
) => {
  let chunk = responseChunk.trim();
  chunk = chunk.replace(/^data: /, '');
  chunk = chunk.trim();

  if (chunk === '[DONE]') {
    return `data: ${chunk}\n\n`;
  }

  try {
    const parsedChunk: ThalientStreamChunk = JSON.parse(chunk);
    return (
      `data: ${JSON.stringify({
        id: parsedChunk.id,
        object: parsedChunk.object,
        created: parsedChunk.created,
        model: parsedChunk.model,
        provider: THALIENT,
        choices: parsedChunk.choices.map((choice) => ({
          index: choice.index,
          delta: choice.delta,
          ...(choice.logprobs !== undefined && { logprobs: choice.logprobs }),
          finish_reason: choice.finish_reason,
        })),
        ...(parsedChunk.usage && { usage: parsedChunk.usage }),
      })}` + '\n\n'
    );
  } catch (error) {
    console.error(
      'Error parsing Thalient stream chunk:',
      error,
      'Chunk:',
      chunk
    );
    return `data: ${chunk}\n\n`;
  }
};
