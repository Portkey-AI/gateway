import { encryptJson } from '@gateway/control-schema';
import { resolveRequest } from '../src/resolve';
import { createConfigServiceApp } from '../src/app';

describe('config service resolve', () => {
  beforeAll(() => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
  });

  it('resolves config id and provider slug with injected query', async () => {
    const deps = {
      query: async (sql: string) => {
        if (sql.includes('FROM configs')) {
          return {
            rows: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-1',
                deleted_at: null,
                version_no: 2,
                config: { provider: '@openai-prod' },
              },
            ],
          };
        }
        if (sql.includes('FROM workspaces')) {
          return { rows: [{ enforcements: { cacheTtlMs: 5000 } }] };
        }
        if (sql.includes('FROM providers')) {
          return {
            rows: [
              {
                provider_type: 'openai',
                credentials_ciphertext: encryptJson({ api_key: 'sk-1' }),
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const out = await resolveRequest(deps, { configId: 'cfg-1' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.envelope.configId).toBe('cfg-1');
      expect(out.envelope.configVersion).toBe(2);
      expect(out.envelope.enforcements).toEqual({ cacheTtlMs: 5000 });
      expect(out.envelope.etag).toBe('cfg-1:2');
    }
  });

  it('rejects unknown api key', async () => {
    const deps = { query: async () => ({ rows: [] }) };
    const out = await resolveRequest(deps, { apiKey: 'pk_nope' });
    expect(out.status).toBe(401);
  });

  it('requires matching token header', async () => {
    const app = createConfigServiceApp({
      pool: { query: async () => ({ rows: [] }) },
      token: 'secret',
    });
    const res = await app.request('/internal/resolve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ configId: 'x' }),
    });
    expect(res.status).toBe(401);
  });
});
