import { GatewayError } from '../../errors/GatewayError';
import { ErrorResponse, ParameterConfig } from '../types';
import { generateErrorResponse } from '../utils';

export const explicitOpenAIModel = (operation: string): ParameterConfig => ({
  param: 'model',
  required: true,
  default: () => {
    throw new GatewayError(
      `OpenAI ${operation} requires an explicit model because its legacy default is no longer supported.`,
      400
    );
  },
  transform: ({ model }) => {
    if (model === 'portkey-default') {
      throw new GatewayError(
        `OpenAI ${operation} requires an explicit model; portkey-default is unavailable.`,
        400
      );
    }
    return model;
  },
});

export const OpenAIErrorResponseTransform: (
  response: ErrorResponse,
  provider: string
) => ErrorResponse = (response, provider) => {
  return generateErrorResponse(
    {
      ...response.error,
    },
    provider
  );
};
