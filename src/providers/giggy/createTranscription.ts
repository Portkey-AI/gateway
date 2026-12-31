import { GIGGY } from '../../globals';
import { ErrorResponse } from '../types';
import { OpenAIErrorResponseTransform } from '../openai/utils';

export const GiggyCreateTranscriptionResponseTransform: (
  response: Response | ErrorResponse,
  responseStatus: number
) => Response | ErrorResponse = (response, responseStatus) => {
  if (responseStatus !== 200 && 'error' in response) {
    return OpenAIErrorResponseTransform(response, GIGGY);
  }

  return response;
};
