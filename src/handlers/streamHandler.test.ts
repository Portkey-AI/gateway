import { readAWSStream } from './streamHandler';

const messageStart = Buffer.from(
  'AAAAdgAAAFKW1freDTptZXNzYWdlLXR5cGUHAAVldmVudAs6ZXZlbnQtdHlwZQcADG1lc3NhZ2VTdGFydA06Y29udGVudC10eXBlBwAQYXBwbGljYXRpb24vanNvbnsicm9sZSI6ImFzc2lzdGFudCJ9HMa+GA==',
  'base64'
);
const messageStop = Buffer.from(
  'AAAAegAAAFHKLEZlDTptZXNzYWdlLXR5cGUHAAVldmVudAs6ZXZlbnQtdHlwZQcAC21lc3NhZ2VTdG9wDTpjb250ZW50LXR5cGUHABBhcHBsaWNhdGlvbi9qc29ueyJzdG9wUmVhc29uIjoiZW5kX3R1cm4ifT3DO/o=',
  'base64'
);

async function readFrames(chunks: Uint8Array[]) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  const payloads = [];
  for await (const payload of readAWSStream(
    stream.getReader(),
    (chunk: string) => JSON.parse(chunk),
    'bedrock-test',
    true,
    {}
  )) {
    payloads.push(payload);
  }
  return payloads;
}

describe('readAWSStream', () => {
  test.each([
    ['unsplit', [messageStart]],
    [
      'split inside the length prefix',
      [messageStart.subarray(0, 2), messageStart.subarray(2)],
    ],
    [
      'split inside the body',
      [messageStart.subarray(0, -5), messageStart.subarray(-5)],
    ],
  ])('reads a frame that is %s', async (_label, chunks) => {
    await expect(readFrames(chunks)).resolves.toEqual([{ role: 'assistant' }]);
  });

  test('reads consecutive frames when the second length prefix is split', async () => {
    await expect(
      readFrames([
        Buffer.concat([messageStart, messageStop.subarray(0, 2)]),
        messageStop.subarray(2),
      ])
    ).resolves.toEqual([{ role: 'assistant' }, { stopReason: 'end_turn' }]);
  });

  test('returns no payloads for an empty stream', async () => {
    await expect(readFrames([])).resolves.toEqual([]);
  });

  test('does not decode a truncated final frame', async () => {
    await expect(
      readFrames([messageStart, messageStop.subarray(0, -1)])
    ).resolves.toEqual([{ role: 'assistant' }]);
  });
});
