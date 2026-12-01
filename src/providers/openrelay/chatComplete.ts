import { Params } from '../../types/requestBody';
import { OpenAIChatCompleteConfig } from '../openai/chatComplete';
import { ParameterConfig, ProviderConfig } from '../types';

// Kimi K3.1 Pro returns 400 when frequency_penalty or presence_penalty is set,
// so these two params are left out of requests for that model.
const MODELS_WITHOUT_PENALTY_PARAMS = ['openrelay/kimi-k3.1-pro'];

const penaltyParam = (
  key: 'frequency_penalty' | 'presence_penalty'
): ParameterConfig => ({
  ...(OpenAIChatCompleteConfig[key] as ParameterConfig),
  transform: (params: Params) =>
    MODELS_WITHOUT_PENALTY_PARAMS.includes(params.model ?? '')
      ? undefined
      : params[key],
});

// Chat params that OpenRelay handles differently from the OpenAI defaults.
export const OpenRelayChatCompleteExtraParams: ProviderConfig = {
  top_k: { param: 'top_k' },
  frequency_penalty: penaltyParam('frequency_penalty'),
  presence_penalty: penaltyParam('presence_penalty'),
};
