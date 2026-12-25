export interface SyncContext {
  baseUrl: string;
  token?: string;
}

export interface ArtifactRef {
  type: 'cfg' | 'key' | 'enf';
  id: string;
  version: number;
}

export interface BootstrapResponseData {
  workspaceId: string;
  release: number;
  manifest: {
    workspaceId: string;
    release: number;
    configs: Record<string, number>;
    keys: Record<string, number>;
    enforcements: number | null;
  };
  keyId?: string;
  artifacts: { key?: any; config?: any; enforcements?: any };
}

export interface ConfigSyncClient {
  bootstrap(
    ctx: SyncContext,
    input: { apiKey?: string; configId?: string }
  ): Promise<{ status: number; data?: BootstrapResponseData; error?: string }>;
  fetchReleases(
    ctx: SyncContext,
    workspaceIds: string[]
  ): Promise<Record<string, number>>;
  fetchManifest(
    ctx: SyncContext,
    workspaceId: string,
    release: number
  ): Promise<any | null>;
  fetchArtifactsBatch(
    ctx: SyncContext,
    workspaceId: string,
    refs: ArtifactRef[]
  ): Promise<Record<string, any> | null>;
}

function headers(ctx: SyncContext) {
  return {
    'content-type': 'application/json',
    ...(ctx.token ? { 'x-config-service-token': ctx.token } : {}),
  };
}

export const httpConfigSyncClient: ConfigSyncClient = {
  async bootstrap(ctx, input) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/bootstrap`,
      { method: 'POST', headers: headers(ctx), body: JSON.stringify(input) }
    );
    if (res.ok) {
      const body: any = await res.json();
      return { status: 200, data: body.data };
    }
    return { status: res.status, error: 'bootstrap_failed' };
  },
  async fetchReleases(ctx, workspaceIds) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/releases`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ workspaceIds }),
      }
    );
    if (!res.ok) throw new Error('releases_failed');
    const body: any = await res.json();
    return body.data ?? {};
  },
  async fetchManifest(ctx, workspaceId, release) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/manifests/${workspaceId}/${release}`,
      { headers: headers(ctx) }
    );
    if (!res.ok) return null;
    const body: any = await res.json();
    return body.data ?? null;
  },
  async fetchArtifactsBatch(ctx, workspaceId, refs) {
    const res = await fetch(
      `${ctx.baseUrl.replace(/\/$/, '')}/internal/artifacts/batch`,
      {
        method: 'POST',
        headers: headers(ctx),
        body: JSON.stringify({ workspaceId, refs }),
      }
    );
    if (!res.ok) return null;
    const body: any = await res.json();
    return body.data ?? null;
  },
};
