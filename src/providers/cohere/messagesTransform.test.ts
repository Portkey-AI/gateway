import { CohereChatCompleteConfig } from './chatComplete';
import { Params } from '../../types/requestBody';

describe('CohereChatCompleteConfig messages transform', () => {
  const messagesConfig = CohereChatCompleteConfig.messages;
  if (Array.isArray(messagesConfig)) {
    throw new Error('Cohere messages config should be an object');
  }
  const transform = messagesConfig.transform! as (params: Params) => any;

  it('preserves assistant tool_calls and tool tool_call_id', () => {
    const messages: any[] = [
      { role: 'user', content: 'weather in Toronto?' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"Toronto"}' },
          },
        ],
      },
      { role: 'tool', content: '{"temperature":21}', tool_call_id: 'call_1' },
    ];

    expect(transform({ messages } as Params)).toEqual(messages);
  });

  it('remaps developer role to system without dropping other fields', () => {
    const messages: any[] = [
      { role: 'developer', content: 'Be concise', name: 'policy' },
    ];

    expect(transform({ messages } as Params)).toEqual([
      { role: 'system', content: 'Be concise', name: 'policy' },
    ]);
  });

  it('leaves regular messages unchanged', () => {
    const messages: any[] = [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi' },
    ];

    expect(transform({ messages } as Params)).toEqual(messages);
  });
});
