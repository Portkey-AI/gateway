import { dispatchOutboxOnce } from '../src/outboxDispatcher';

describe('dispatchOutboxOnce', () => {
  it('publishes unpublished events and marks them', async () => {
    const updates: any[] = [];
    const pool = {
      query: async (sql: string, params?: any[]) => {
        if (sql.includes('SELECT id')) {
          return {
            rows: [
              { id: '1', type: 'config.updated', payload: { configId: 'c1' } },
              { id: '2', type: 'config.updated', payload: { configId: 'c2' } },
            ],
          };
        }
        if (sql.includes('UPDATE outbox_events')) {
          updates.push(params);
          return { rows: [] };
        }
        return { rows: [] };
      },
    };
    const published: any[] = [];
    const count = await dispatchOutboxOnce(pool, async (m) => {
      published.push(m);
    });
    expect(count).toBe(2);
    expect(published).toEqual([
      { type: 'config.updated', payload: { configId: 'c1' } },
      { type: 'config.updated', payload: { configId: 'c2' } },
    ]);
    expect(updates).toEqual([['1'], ['2']]);
  });
});
