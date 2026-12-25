import { dispatchOutboxOnce } from '../../admin-api/src/outboxDispatcher';

describe('provider change invalidation payload', () => {
  it('publishes provider.updated with workspaceId', async () => {
    const pool = {
      query: async (sql: string) => {
        if (sql.includes('SELECT id')) {
          return {
            rows: [
              {
                id: '9',
                type: 'provider.updated',
                payload: {
                  workspaceId: 'ws-1',
                  providerId: 'p-1',
                  slug: 'openai-prod',
                },
              },
            ],
          };
        }
        return { rows: [] };
      },
    };
    const published: any[] = [];
    await dispatchOutboxOnce(pool, async (m) => {
      published.push(m);
    });
    expect(published[0]).toEqual({
      type: 'provider.updated',
      payload: {
        workspaceId: 'ws-1',
        providerId: 'p-1',
        slug: 'openai-prod',
      },
    });
  });
});
