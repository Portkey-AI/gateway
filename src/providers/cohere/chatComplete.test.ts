import { CohereChatCompleteConfig } from './chatComplete';

const transformMessages = (messages: any[]) =>
  (CohereChatCompleteConfig.messages as any).transform({ messages });

describe('Cohere messages transform', () => {
  it('keeps tool_calls and tool_call_id for multi-turn tool calling', () => {
    const toolCalls = [
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"Toronto"}' },
      },
    ];
    const result = transformMessages([
      { role: 'user', content: 'weather in Toronto?' },
      { role: 'assistant', content: null, tool_calls: toolCalls },
      { role: 'tool', content: '{"temperature":21}', tool_call_id: 'call_1' },
    ]);
    expect(result[1]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: toolCalls,
    });
    expect(result[2]).toEqual({
      role: 'tool',
      content: '{"temperature":21}',
      tool_call_id: 'call_1',
    });
  });

  it('still maps developer to system and adds no empty tool fields', () => {
    expect(transformMessages([{ role: 'developer', content: 'be brief' }])).toEqual([
      { role: 'system', content: 'be brief' },
    ]);
  });
});
