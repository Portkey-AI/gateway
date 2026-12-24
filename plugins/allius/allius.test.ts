import { handler } from './redact';
import { restore } from './restore';

// What the fake Allius swaps each real value for. A made-up person.
const STAND_INS: Record<string, string> = {
  'Sara Whitfield': 'Sylvie Nakashima',
  'sara@example.com': 'ingrid.sinclair@outlook.com',
  '07700 900123': '07700 900456',
};

const sent: any[] = [];

/** POST /v1/redact as Allius answers it: stand-ins in the text and a map from each stand-in to its real value. */
const fakeAllius = (status = 200, body?: unknown) =>
  jest.fn(async (url: string, init: any) => {
    const payload = JSON.parse(init.body);
    sent.push({ url, headers: init.headers, payload });
    if (status !== 200 || body !== undefined) {
      return new Response(JSON.stringify(body ?? {}), { status });
    }
    let text: string = payload.text;
    const map: Record<string, string> = { ...(payload.map ?? {}) };
    for (const [real, standIn] of Object.entries(STAND_INS)) {
      if (text.includes(real)) {
        map[standIn] = real;
        text = text.split(real).join(standIn);
      }
    }
    return new Response(JSON.stringify({ object: 'redaction', text, map }), {
      status: 200,
    });
  });

const parameters = (extra: Record<string, unknown> = {}) => ({
  credentials: { apiKey: 'test-key' },
  ...extra,
});

const chatContext = () => ({
  requestType: 'chatComplete' as const,
  request: {
    json: {
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'You write short replies.' },
        {
          role: 'user',
          content: 'Sara Whitfield (sara@example.com) asked for a refund.',
        },
        { role: 'assistant', content: 'Noted.' },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Reply to Sara Whitfield; her number is 07700 900123.',
            },
            {
              type: 'image_url',
              image_url: { url: 'https://example.com/receipt.png' },
            },
          ],
        },
      ],
    },
  },
  response: { json: null as any },
});

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
  sent.length = 0;
});

describe('allius redact (beforeRequestHook)', () => {
  it('replaces personal details in every message, keeping one stand-in per person', async () => {
    global.fetch = fakeAllius() as any;
    const context = chatContext();

    const result = await handler(
      context,
      parameters({ mode: 'medical', strict: true }),
      'beforeRequestHook'
    );

    expect(result.verdict).toBe(true);
    expect(result.transformed).toBe(true);
    expect(result.data).toEqual({ replaced: 3 });
    const messages = result.transformedData.request.json.messages;
    expect(messages[1].content).toBe(
      'Sylvie Nakashima (ingrid.sinclair@outlook.com) asked for a refund.'
    );
    expect(messages[3].content[0].text).toBe(
      'Reply to Sylvie Nakashima; her number is 07700 900456.'
    );
    expect(messages[3].content[1]).toEqual(
      context.request.json.messages[3].content[1]
    );
    // The original request object is not modified in place.
    expect(context.request.json.messages[1].content).toContain(
      'Sara Whitfield'
    );

    expect(sent.map((s) => s.payload.text)).toEqual([
      'You write short replies.',
      'Sara Whitfield (sara@example.com) asked for a refund.',
      'Noted.',
      'Reply to Sara Whitfield; her number is 07700 900123.',
    ]);
    expect(sent[0].payload.map).toBeUndefined();
    expect(sent[3].payload.map).toEqual({
      'Sylvie Nakashima': 'Sara Whitfield',
      'ingrid.sinclair@outlook.com': 'sara@example.com',
    });
    expect(sent[0].payload).toMatchObject({ mode: 'medical', strict: true });
    expect(sent[0].url).toBe('https://allius.app/v1/redact');
    expect(sent[0].headers.Authorization).toBe('Bearer test-key');
  });

  it('redacts the system prompt and text blocks of a Messages request', async () => {
    global.fetch = fakeAllius() as any;
    const context: any = {
      requestType: 'messages',
      request: {
        json: {
          system: 'The customer is Sara Whitfield.',
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: 'Email sara@example.com' }],
            },
          ],
        },
      },
    };
    const result = await handler(context, parameters(), 'beforeRequestHook');
    expect(result.transformedData.request.json.system).toBe(
      'The customer is Sylvie Nakashima.'
    );
    expect(
      result.transformedData.request.json.messages[0].content[0].text
    ).toBe('Email ingrid.sinclair@outlook.com');
  });

  it('leaves a request with nothing personal untouched', async () => {
    global.fetch = fakeAllius() as any;
    const context: any = {
      requestType: 'chatComplete',
      request: {
        json: { messages: [{ role: 'user', content: 'What is 2 + 2?' }] },
      },
    };
    const result = await handler(context, parameters(), 'beforeRequestHook');
    expect(result.verdict).toBe(true);
    expect(result.transformed).toBeUndefined();
    expect(result.transformedData.request.json).toBeNull();
  });

  it.each([
    [422, { error: { message: 'the name check could not decide' } }],
    [401, { error: 'Invalid API key.' }],
    [503, { error: 'unavailable' }],
  ])(
    'fails the verdict when Allius answers %s, so a deny guardrail blocks the unchecked request',
    async (status, body) => {
      global.fetch = fakeAllius(status, body) as any;
      const result = await handler(
        chatContext(),
        parameters(),
        'beforeRequestHook'
      );
      // A failed verdict, not an error: the gateway lets an erroring check pass unless failOnError is set.
      expect(result.verdict).toBe(false);
      expect(result.error).toBeNull();
      expect(result.data.error).toMatch(/^Allius could not check the request/);
      expect(result.transformedData.request.json).toBeNull();
    }
  );

  it('fails the verdict without an API key', async () => {
    global.fetch = fakeAllius() as any;
    const result = await handler(
      chatContext(),
      { credentials: {} },
      'beforeRequestHook'
    );
    expect(result.verdict).toBe(false);
    expect(sent).toHaveLength(0);
  });
});

describe('allius restore (afterRequestHook)', () => {
  it('puts the real values back in the reply without calling Allius', async () => {
    global.fetch = fakeAllius() as any;
    const context = chatContext();
    await handler(context, parameters(), 'beforeRequestHook');
    const callsBeforeReply = sent.length;

    context.response.json = {
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content:
              'Hi Sylvie, I will call 07700 900456 and copy INGRID.SINCLAIR@OUTLOOK.COM. Sylvie Nakashima, thanks.',
          },
        },
      ],
    };
    const result = await handler(context, parameters(), 'afterRequestHook');

    expect(result.transformed).toBe(true);
    expect(
      result.transformedData.response.json.choices[0].message.content
    ).toBe(
      'Hi Sara, I will call 07700 900123 and copy SARA@EXAMPLE.COM. Sara Whitfield, thanks.'
    );
    expect(sent).toHaveLength(callsBeforeReply);
  });

  it('keeps the shape of a Messages reply', async () => {
    global.fetch = fakeAllius() as any;
    const context: any = {
      requestType: 'messages',
      request: {
        json: {
          messages: [{ role: 'user', content: 'Write to Sara Whitfield' }],
        },
      },
    };
    await handler(context, parameters(), 'beforeRequestHook');
    context.response = {
      json: {
        content: [
          { type: 'text', text: 'Dear Sylvie Nakashima,' },
          { type: 'tool_use', id: 't1', name: 'send', input: {} },
        ],
      },
    };
    const result = await handler(context, parameters(), 'afterRequestHook');
    expect(result.transformedData.response.json.content).toEqual([
      { type: 'text', text: 'Dear Sara Whitfield,' },
      { type: 'tool_use', id: 't1', name: 'send', input: {} },
    ]);
  });

  it('does nothing for a request it did not redact, or when restore is off', async () => {
    global.fetch = fakeAllius() as any;
    const untouched: any = {
      requestType: 'chatComplete',
      response: {
        json: { choices: [{ message: { content: 'Sylvie Nakashima' } }] },
      },
    };
    expect(
      (await handler(untouched, parameters(), 'afterRequestHook')).transformed
    ).toBeUndefined();

    const context = chatContext();
    await handler(context, parameters(), 'beforeRequestHook');
    context.response.json = {
      choices: [{ message: { content: 'Sylvie Nakashima' } }],
    };
    const result = await handler(
      context,
      parameters({ restore: false }),
      'afterRequestHook'
    );
    expect(result.transformed).toBeUndefined();
  });
});

describe('restore', () => {
  const map = {
    'Sylvie Nakashima': 'Sara Whitfield',
    'ingrid.sinclair@outlook.com': 'sara@example.com',
  };

  it('replaces whole stand-ins, their all-lower and all-upper forms, and a lone half name', () => {
    expect(
      restore(
        'SYLVIE NAKASHIMA wrote to ingrid.sinclair@outlook.com; Sylvie agreed.',
        map
      )
    ).toBe('SARA WHITFIELD wrote to sara@example.com; Sara agreed.');
  });

  it('leaves a half name inside a longer word alone', () => {
    expect(restore('Sylvies and SylvieX', map)).toBe('Sylvies and SylvieX');
  });

  it('skips a half name that is also part of a real name', () => {
    expect(restore('Sam met Sam Price', { 'Sam Price': 'Sam Hale' })).toBe(
      'Sam met Sam Hale'
    );
  });
});
