import { readAWSStream } from '../streamHandler';
import { Params } from '../../types/requestBody';

function buildAWSEventStreamFrame(
  payloadBytes: Uint8Array,
  headerBytes: Uint8Array = new Uint8Array(0)
): Uint8Array {
  const totalLength = 12 + headerBytes.length + payloadBytes.length + 4;
  const frame = new Uint8Array(totalLength);
  const view = new DataView(frame.buffer);
  view.setUint32(0, totalLength, false);
  view.setUint32(4, headerBytes.length, false);
  // Bytes 8..11: prelude CRC placeholder
  frame.set(headerBytes, 12);
  frame.set(payloadBytes, 12 + headerBytes.length);
  // Last 4 bytes: message CRC placeholder
  return frame;
}

function buildJsonFrame(
  obj: Record<string, unknown>,
  headerBytes?: Uint8Array
): Uint8Array {
  return buildAWSEventStreamFrame(
    new TextEncoder().encode(JSON.stringify(obj)),
    headerBytes
  );
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    merged.set(arr, offset);
    offset += arr.length;
  }
  return merged;
}

function createReader(chunks: Uint8Array[]): ReadableStreamDefaultReader {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return stream.getReader() as unknown as ReadableStreamDefaultReader;
}

async function collectAWSStream(
  chunks: Uint8Array[],
  transformFunction?: Function,
  gatewayRequest: Params = { model: 'anthropic.claude-3-5-sonnet' }
): Promise<unknown[]> {
  const results: unknown[] = [];
  for await (const item of readAWSStream(
    createReader(chunks),
    transformFunction,
    'bedrock-test-id',
    true,
    gatewayRequest
  )) {
    results.push(item);
  }
  return results;
}

describe('readAWSStream', () => {
  it('parses multiple frames with EventStream headers packed in a single chunk', async () => {
    const headerBytes = new Uint8Array([
      11, 58, 101, 118, 101, 110, 116, 45, 116, 121, 112, 101, 7, 0, 5, 99, 104,
      117, 110, 107,
    ]);
    const frame1 = buildJsonFrame({ delta: { text: 'first' } }, headerBytes);
    const frame2 = buildJsonFrame({ delta: { text: 'second' } }, headerBytes);

    const payloads = await collectAWSStream(
      [concatBytes(frame1, frame2)],
      (p: string) => p
    );
    expect(payloads).toEqual([
      JSON.stringify({ delta: { text: 'first' } }),
      JSON.stringify({ delta: { text: 'second' } }),
    ]);
  });

  it('handles chunk boundary leaving 1 or 2 bytes of the next frame 4-byte length prefix', async () => {
    const frame1 = buildJsonFrame({ delta: { text: 'Hello' } });
    const frame2 = buildJsonFrame({ delta: { text: ' world' } });
    const combined = concatBytes(frame1, frame2);

    for (const splitOffset of [frame1.length + 1, frame1.length + 2]) {
      const chunks = [
        combined.subarray(0, splitOffset),
        combined.subarray(splitOffset),
      ];
      const payloads = await collectAWSStream(chunks, (p: string) => p);
      expect(payloads).toEqual([
        JSON.stringify({ delta: { text: 'Hello' } }),
        JSON.stringify({ delta: { text: ' world' } }),
      ]);
    }
  });

  it('handles chunk boundary leaving 3 bytes of a >= 256-byte frame 4-byte length prefix', async () => {
    const frame1 = buildJsonFrame({ delta: { text: 'start' } });
    // Ensure frame2 is >= 256 bytes so byte 2 of its 4-byte total-length field is non-zero (0x01)
    const longText = 'x'.repeat(280);
    const frame2 = buildJsonFrame({ delta: { text: longText } });
    expect(frame2.length).toBeGreaterThanOrEqual(256);

    const frame3 = buildJsonFrame({ delta: { text: 'end' } });
    const combined = concatBytes(frame1, frame2, frame3);

    const splitOffset = frame1.length + 3;
    const chunks = [
      combined.subarray(0, splitOffset),
      combined.subarray(splitOffset),
    ];

    const payloads = await collectAWSStream(chunks, (p: string) => p);
    expect(payloads).toEqual([
      JSON.stringify({ delta: { text: 'start' } }),
      JSON.stringify({ delta: { text: longText } }),
      JSON.stringify({ delta: { text: 'end' } }),
    ]);
  });

  it('handles an initial chunk smaller than 4 bytes', async () => {
    const longText = 'a'.repeat(280);
    const frame = buildJsonFrame({ delta: { text: longText } });
    expect(frame.length).toBeGreaterThanOrEqual(256);

    for (const firstChunkSize of [1, 2, 3]) {
      const chunks = [
        frame.subarray(0, firstChunkSize),
        frame.subarray(firstChunkSize),
      ];
      const payloads = await collectAWSStream(chunks, (p: string) => p);
      expect(payloads).toEqual([JSON.stringify({ delta: { text: longText } })]);
    }
  });

  it('parses multiple frames delivered 1 byte at a time including array transforms', async () => {
    const frame1 = buildJsonFrame({ delta: { text: 'Hi' } });
    const frame2 = buildJsonFrame({ stopReason: 'end_turn' });
    const frame3 = buildJsonFrame({
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    });
    const combined = concatBytes(frame1, frame2, frame3);
    const singleByteChunks = Array.from(
      combined,
      (byte) => new Uint8Array([byte])
    );

    const transform = (
      payload: string,
      fallbackId: string,
      streamState: { stopReason?: string }
    ) => {
      const parsed = JSON.parse(payload);
      if (parsed.delta?.text) {
        return `${fallbackId}:${parsed.delta.text}`;
      }
      if (parsed.stopReason) {
        streamState.stopReason = parsed.stopReason;
        return '';
      }
      if (parsed.usage) {
        return [
          `usage:${parsed.usage.totalTokens}:${streamState.stopReason}`,
          'data: [DONE]\n\n',
        ];
      }
      return payload;
    };

    const results = (await collectAWSStream(singleByteChunks, transform, {
      model: 'anthropic.claude-3-5-sonnet',
    })) as string[];

    expect(results).toEqual([
      'bedrock-test-id:Hi',
      '',
      'usage:15:end_turn',
      'data: [DONE]\n\n',
    ]);
  });

  it('decodes base64 invoke-with-response-stream bytes frames across split 4-byte length prefixes', async () => {
    const inner1 = JSON.stringify({ completion: 'foo' });
    const inner2 = JSON.stringify({ completion: 'bar'.repeat(100) });
    const frame1 = buildJsonFrame({
      bytes: Buffer.from(inner1).toString('base64'),
    });
    const frame2 = buildJsonFrame({
      bytes: Buffer.from(inner2).toString('base64'),
    });
    const combined = concatBytes(frame1, frame2);

    const chunks = [
      combined.subarray(0, frame1.length + 2),
      new Uint8Array(0),
      combined.subarray(frame1.length + 2),
    ];

    const payloads = await collectAWSStream(chunks, (p: string) => p);
    expect(payloads).toEqual([inner1, inner2]);
  });

  it('yields raw binary frames when transformFunction is undefined even with split 4-byte length prefixes', async () => {
    const emptyPayloadFrame = buildAWSEventStreamFrame(new Uint8Array(0));
    const jsonFrame = buildJsonFrame({ delta: { text: 'ok' } });
    const combined = concatBytes(emptyPayloadFrame, jsonFrame);

    const chunks = [
      combined.subarray(0, emptyPayloadFrame.length + 2),
      combined.subarray(emptyPayloadFrame.length + 2),
    ];

    const rawFrames = (await collectAWSStream(
      chunks,
      undefined
    )) as Uint8Array[];
    expect(rawFrames).toHaveLength(2);
    expect(Array.from(rawFrames[0])).toEqual(Array.from(emptyPayloadFrame));
    expect(Array.from(rawFrames[1])).toEqual(Array.from(jsonFrame));
  });

  it('terminates cleanly when stream ends with 1-3 truncated trailing bytes', async () => {
    const frame1 = buildJsonFrame({ delta: { text: 'complete' } });
    const trailingLengthPrefix = new Uint8Array([0x00, 0x00, 0x01]);

    for (const trailingLength of [1, 2, 3]) {
      const truncatedPrefix = trailingLengthPrefix.subarray(0, trailingLength);
      const chunks = [concatBytes(frame1, truncatedPrefix)];

      const payloads = await collectAWSStream(chunks, (p: string) => p);
      expect(payloads).toEqual([
        JSON.stringify({ delta: { text: 'complete' } }),
      ]);
    }
  });

  it('throws an error on malformed frames with total length smaller than 16 bytes', async () => {
    const malformedZero = new Uint8Array(16); // totalLength = 0
    await expect(collectAWSStream([malformedZero], undefined)).rejects.toThrow(
      'Invalid AWS event stream message length: 0'
    );

    const malformedShort = new Uint8Array(16);
    new DataView(malformedShort.buffer).setUint32(0, 12, false);
    await expect(
      collectAWSStream([malformedShort], (p: string) => p)
    ).rejects.toThrow('Invalid AWS event stream message length: 12');
  });
});
