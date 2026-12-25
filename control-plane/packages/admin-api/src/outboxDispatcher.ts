export interface OutboxRow {
  id: string;
  type: string;
  payload: Record<string, any>;
}

export async function dispatchOutboxOnce(
  pool: { query: (sql: string, params?: any[]) => Promise<any> },
  publish: (message: {
    type: string;
    payload: Record<string, any>;
  }) => Promise<void>,
  batchSize = 100
): Promise<number> {
  const res = await pool.query(
    `SELECT id, type, payload FROM outbox_events
     WHERE published_at IS NULL ORDER BY id LIMIT $1`,
    [batchSize]
  );
  const rows: OutboxRow[] = res.rows;
  let published = 0;
  for (const row of rows) {
    await publish({ type: row.type, payload: row.payload });
    await pool.query(
      'UPDATE outbox_events SET published_at = now() WHERE id = $1',
      [row.id]
    );
    published += 1;
  }
  return published;
}
