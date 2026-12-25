import { resolveRequest } from '../src/resolve';

describe('default config on api key', () => {
  it('uses key default_config_id when no configId passed', async () => {
    const deps = {
      query: async (sql: string) => {
        if (sql.includes('FROM api_keys')) {
          return {
            rows: [
              {
                id: 'key-1',
                workspace_id: 'ws-1',
                status: 'active',
                expires_at: null,
                default_config_id: 'cfg-1',
                scopes: ['read'],
              },
            ],
          };
        }
        if (sql.includes('FROM configs')) {
          return {
            rows: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-1',
                deleted_at: null,
                version_no: 1,
                config: { provider: 'openai', api_key: 'sk' },
              },
            ],
          };
        }
        if (sql.includes('FROM workspaces')) {
          return { rows: [{ enforcements: {} }] };
        }
        return { rows: [] };
      },
    };
    const out = await resolveRequest(deps, { apiKey: 'pk_any' });
    expect(out.status).toBe(200);
    if (out.status === 200) {
      expect(out.envelope.configId).toBe('cfg-1');
      expect(out.envelope.apiKey?.id).toBe('key-1');
    }
  });

  it('rejects config belonging to a different workspace', async () => {
    const deps = {
      query: async (sql: string) => {
        if (sql.includes('FROM api_keys')) {
          return {
            rows: [
              {
                id: 'key-1',
                workspace_id: 'ws-1',
                status: 'active',
                expires_at: null,
                default_config_id: 'cfg-1',
                scopes: [],
              },
            ],
          };
        }
        if (sql.includes('FROM configs')) {
          return {
            rows: [
              {
                id: 'cfg-1',
                workspace_id: 'ws-OTHER',
                deleted_at: null,
                version_no: 1,
                config: {},
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const out = await resolveRequest(deps, { apiKey: 'pk_any' });
    expect(out.status).toBe(404);
  });
});
