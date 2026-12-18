import { AnthropicChatCompleteConfig } from './chatComplete';
import { Options, Params } from '../../types/requestBody';
import { ParameterConfig } from '../types';

const transformTools = (parameters: Record<string, any>) => {
  const config = AnthropicChatCompleteConfig.tools as ParameterConfig;
  return config.transform!(
    {
      model: 'claude-sonnet-4-5',
      tools: [
        {
          type: 'function',
          function: { name: 'lookup_item', parameters },
        },
      ],
    } as Params,
    {} as Options
  );
};

describe('AnthropicChatCompleteConfig tools', () => {
  test('keeps draft-07 definitions so #/definitions refs still resolve', () => {
    const item = { type: 'object', properties: { x: { type: 'string' } } };
    const [tool] = transformTools({
      type: 'object',
      properties: { item: { $ref: '#/definitions/Item' } },
      definitions: { Item: item },
    });
    expect(tool.input_schema.definitions).toEqual({ Item: item });
    expect(tool.input_schema.properties.item).toEqual({
      $ref: '#/definitions/Item',
    });
  });

  test('keeps $defs and definitions apart when both use the same name', () => {
    const [tool] = transformTools({
      type: 'object',
      properties: {
        a: { $ref: '#/$defs/Item' },
        b: { $ref: '#/definitions/Item' },
      },
      $defs: { Item: { type: 'string' } },
      definitions: { Item: { type: 'number' } },
    });
    expect(tool.input_schema.$defs).toEqual({ Item: { type: 'string' } });
    expect(tool.input_schema.definitions).toEqual({ Item: { type: 'number' } });
  });

  test('adds no definitions key to a schema without one', () => {
    const [tool] = transformTools({
      type: 'object',
      properties: { q: { type: 'string' } },
    });
    expect(tool.input_schema).not.toHaveProperty('definitions');
  });
});
