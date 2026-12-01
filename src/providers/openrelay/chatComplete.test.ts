import { Options, Params } from '../../types/requestBody';
import { ParameterConfig } from '../types';
import { OpenRelayChatCompleteExtraParams } from './chatComplete';

const transform = (key: string, params: Params) =>
  (OpenRelayChatCompleteExtraParams[key] as ParameterConfig).transform?.(
    params,
    {} as Options
  );

describe('OpenRelay chat params', () => {
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  it.each(['frequency_penalty', 'presence_penalty'])(
    'leaves %s out for Kimi K3.1 Pro',
    (key) => {
      const params = { model: 'openrelay/kimi-k3.1-pro', messages, [key]: 0.5 };
      expect(transform(key, params)).toBeUndefined();
    }
  );

  it.each(['frequency_penalty', 'presence_penalty'])(
    'forwards %s for other models',
    (key) => {
      const params = {
        model: 'openrelay/glm-5.3-flash',
        messages,
        [key]: -0.5,
      };
      expect(transform(key, params)).toBe(-0.5);
    }
  );

  it('keeps the OpenAI range for the penalties and forwards top_k', () => {
    const penalty =
      OpenRelayChatCompleteExtraParams.frequency_penalty as ParameterConfig;
    expect([penalty.param, penalty.min, penalty.max]).toEqual([
      'frequency_penalty',
      -2,
      2,
    ]);
    expect(OpenRelayChatCompleteExtraParams.top_k).toEqual({ param: 'top_k' });
  });
});
