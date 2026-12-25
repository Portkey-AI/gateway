export async function insertOutbox(
  client: { query: (...a: any[]) => Promise<any> },
  type: string,
  payload: Record<string, any>
): Promise<void> {
  await client.query(
    'INSERT INTO outbox_events (type, payload) VALUES ($1, $2)',
    [type, payload]
  );
}
