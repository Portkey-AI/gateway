import { SyncContext } from './client';
import { WorkspaceSyncer } from './syncer';

export function startWorkspacePoller(options: {
  syncer: WorkspaceSyncer;
  ctx: SyncContext;
  intervalMs: number;
}): () => void {
  const timer = setInterval(() => {
    options.syncer.pollDue(options.ctx).catch(() => {});
  }, options.intervalMs);
  if (typeof (timer as any).unref === 'function') {
    (timer as any).unref();
  }
  return () => clearInterval(timer);
}
