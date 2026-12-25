export interface PublishJobInput {
  workspaceId: string;
  entityType: 'config' | 'provider' | 'apikey' | 'enforcement';
  entityId: string;
}

export async function enqueuePublishJob(
  client: { query: (...a: any[]) => Promise<any> },
  job: PublishJobInput
): Promise<void> {
  await client.query(
    'INSERT INTO publish_jobs (workspace_id, entity_type, entity_id) VALUES ($1,$2,$3)',
    [job.workspaceId, job.entityType, job.entityId]
  );
}
