import { AnthropicChatCompleteConfig } from '../../../../../src/providers/anthropic/chatComplete';
import type { ParameterConfig } from '../../../../../src/providers/types';

const toolsCfg = AnthropicChatCompleteConfig.tools as ParameterConfig;
const transform = toolsCfg.transform as (params: any) => any[];

function toolWithParams(parameters: any) {
  return {
    type: 'function',
    function: {
      name: 'create_user',
      description: 'Create a user',
      parameters,
    },
  };
}

describe('Anthropic tool input_schema $ref dereferencing (#1972)', () => {
  it('dereferences a local $ref pointer against $defs', () => {
    const params: any = {
      tools: [
        toolWithParams({
          type: 'object',
          properties: {
            name: { type: 'string' },
            address: { $ref: '#/$defs/Address' },
          },
          required: ['name'],
          $defs: {
            Address: {
              type: 'object',
              properties: {
                street: { type: 'string' },
                city: { type: 'string' },
              },
              required: ['street'],
            },
          },
        }),
      ],
    };

    const tools = transform(params);
    expect(tools).toHaveLength(1);
    const schema = tools[0].input_schema;

    // The $ref is resolved inline; no dangling $ref remains.
    expect(JSON.stringify(schema)).not.toContain('$ref');
    expect(schema.properties.address).toEqual({
      type: 'object',
      properties: {
        street: { type: 'string' },
        city: { type: 'string' },
      },
      required: ['street'],
    });
    expect(schema.properties.name).toEqual({ type: 'string' });
    expect(schema.required).toEqual(['name']);
  });

  it('dereferences nested $ref pointers inside arrays and objects', () => {
    const params: any = {
      tools: [
        toolWithParams({
          type: 'object',
          properties: {
            tags: {
              type: 'array',
              items: { $ref: '#/$defs/Tag' },
            },
            contact: { $ref: '#/$defs/Contact' },
          },
          $defs: {
            Tag: { type: 'string' },
            Contact: {
              type: 'object',
              properties: {
                email: { $ref: '#/$defs/Email' },
              },
            },
            Email: { type: 'string', format: 'email' },
          },
        }),
      ],
    };

    const tools = transform(params);
    const schema = tools[0].input_schema;

    expect(JSON.stringify(schema)).not.toContain('$ref');
    expect(schema.properties.tags.items).toEqual({ type: 'string' });
    expect(schema.properties.contact.properties.email).toEqual({
      type: 'string',
      format: 'email',
    });
  });

  it('leaves tools without $ref pointers unchanged', () => {
    const params: any = {
      tools: [
        toolWithParams({
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        }),
      ],
    };

    const tools = transform(params);
    expect(tools[0].input_schema).toEqual({
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      $defs: {},
    });
  });

  it('handles a tool with no parameters gracefully', () => {
    const params: any = {
      tools: [
        {
          type: 'function',
          function: { name: 'noop', description: 'Does nothing' },
        },
      ],
    };

    const tools = transform(params);
    expect(tools).toHaveLength(1);
    expect(tools[0].input_schema.type).toBe('object');
  });
});
