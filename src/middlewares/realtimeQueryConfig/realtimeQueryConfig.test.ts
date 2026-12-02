import { Hono } from 'hono';
import { realtimeQueryConfig } from './index';

// The route echoes the x-portkey-* headers the handler would see.
const app = new Hono();
app.get('/v1/realtime', realtimeQueryConfig, (c) => {
  const seen: Record<string, string> = {};
  c.req.raw.headers.forEach((value, name) => {
    if (name.startsWith('x-portkey-') || name === 'authorization')
      seen[name] = value;
  });
  return c.json(seen);
});

const call = async (query: string, headers: Record<string, string> = {}) =>
  (await app.request(`/v1/realtime?${query}`, { headers })).json();

describe('realtimeQueryConfig', () => {
  it('takes non-secret routing settings from the query', async () => {
    expect(
      await call(
        'x-portkey-provider=vertex-ai&x-portkey-vertex-region=europe-west4&x-portkey-vertex-project-id=p1'
      )
    ).toEqual({
      'x-portkey-provider': 'vertex-ai',
      'x-portkey-vertex-region': 'europe-west4',
      'x-portkey-vertex-project-id': 'p1',
    });
    expect(
      await call(
        'x-portkey-azure-resource-name=my-res&x-portkey-azure-deployment-id=gpt-4o.rt_1&x-portkey-azure-api-version=2025-04-01-preview'
      )
    ).toEqual({
      'x-portkey-azure-resource-name': 'my-res',
      'x-portkey-azure-deployment-id': 'gpt-4o.rt_1',
      'x-portkey-azure-api-version': '2025-04-01-preview',
    });
  });

  it('never takes credentials, hosts or configs from the query', async () => {
    expect(
      await call(
        'x-portkey-api-key=k&x-portkey-virtual-key=v&x-portkey-custom-host=https://evil.example&x-portkey-vertex-service-account-json=%7B%7D'
      )
    ).toEqual({});
    expect(await call('x-portkey-config=pc-voice-12')).toEqual({});
    expect(
      await call(
        'x-portkey-config=' +
          encodeURIComponent('{"provider":"openai","api_key":"sk"}')
      )
    ).toEqual({});
  });

  it('refuses values that change the upstream host or path', async () => {
    expect(
      await call(
        'x-portkey-vertex-region=127.0.0.1%3A8443%2F&x-portkey-azure-resource-name=evil.example%2F&x-portkey-vertex-project-id=p%2F..%2Fx&x-portkey-azure-deployment-id=..&x-portkey-azure-api-version=1%26x%3Dy'
      )
    ).toEqual({});
  });

  it('takes a Gemini Live ephemeral token as the provider token', async () => {
    expect(
      await call(
        'x-portkey-provider=google&access_token=' +
          encodeURIComponent('auth_tokens/abc-123')
      )
    ).toEqual({
      'x-portkey-provider': 'google',
      authorization: 'Bearer auth_tokens/abc-123',
    });
  });

  it('never takes a long-lived key as access_token', async () => {
    expect(await call('access_token=AIzaSyFakeKey')).toEqual({});
    expect(
      await call('access_token=auth_tokens/abc', {
        authorization: 'Bearer from-header',
      })
    ).toEqual({ authorization: 'Bearer from-header' });
  });

  it('lets a header win over the same setting in the query', async () => {
    expect(
      await call('x-portkey-provider=google', {
        'x-portkey-provider': 'vertex-ai',
      })
    ).toEqual({ 'x-portkey-provider': 'vertex-ai' });
  });
});
