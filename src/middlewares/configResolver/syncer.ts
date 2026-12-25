import {
  ArtifactRef,
  BootstrapResponseData,
  ConfigSyncClient,
  SyncContext,
} from './client';
import { ArtifactStoreLike } from './store';
import { artifactKey, artifactRefId, manifestKey } from './keys';

export interface Snapshot {
  release: number;
  manifest: {
    workspaceId: string;
    release: number;
    configs: Record<string, number>;
    keys: Record<string, number>;
    enforcements: number | null;
  };
  lastCheckedAt: number;
}

export interface SyncerOptions {
  client: ConfigSyncClient;
  store: ArtifactStoreLike;
  pollIntervalMs: number;
  now?: () => number;
}

export class WorkspaceSyncer {
  private snapshots = new Map<string, Snapshot>();
  private keyMap = new Map<string, { workspaceId: string; keyId: string }>();
  private now: () => number;

  constructor(private opts: SyncerOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  rememberKey(hash: string, info: { workspaceId: string; keyId: string }) {
    this.keyMap.set(hash, info);
  }

  getKeyInfo(hash: string) {
    return this.keyMap.get(hash);
  }

  getSnapshot(workspaceId: string) {
    return this.snapshots.get(workspaceId) ?? null;
  }

  async seedFromBootstrap(
    data: BootstrapResponseData,
    keyHash?: string
  ): Promise<void> {
    await this.opts.store.set(
      manifestKey(data.workspaceId, data.release),
      data.manifest
    );
    if (data.artifacts.key) {
      const kv = data.manifest.keys[data.keyId as string];
      if (kv !== undefined && data.keyId) {
        await this.opts.store.set(
          artifactKey('key', data.keyId, kv),
          data.artifacts.key
        );
      }
    }
    if (data.artifacts.config) {
      const cfgId = data.artifacts.config.configId;
      const ver = data.manifest.configs[cfgId];
      if (ver !== undefined) {
        await this.opts.store.set(
          artifactKey('cfg', cfgId, ver),
          data.artifacts.config
        );
      }
    }
    if (data.artifacts.enforcements && data.manifest.enforcements !== null) {
      await this.opts.store.set(
        artifactKey('enf', data.workspaceId, data.manifest.enforcements),
        data.artifacts.enforcements
      );
    }
    this.snapshots.set(data.workspaceId, {
      release: data.release,
      manifest: data.manifest,
      lastCheckedAt: this.now(),
    });
    if (keyHash && data.keyId) {
      this.rememberKey(keyHash, {
        workspaceId: data.workspaceId,
        keyId: data.keyId,
      });
    }
  }

  private collectRefs(manifest: Snapshot['manifest']): ArtifactRef[] {
    const refs: ArtifactRef[] = [];
    for (const [id, version] of Object.entries(manifest.configs)) {
      refs.push({ type: 'cfg', id, version });
    }
    for (const [id, version] of Object.entries(manifest.keys)) {
      refs.push({ type: 'key', id, version });
    }
    if (manifest.enforcements !== null) {
      refs.push({
        type: 'enf',
        id: manifest.workspaceId,
        version: manifest.enforcements,
      });
    }
    return refs;
  }

  private refsNeedingFetch(
    manifest: Snapshot['manifest'],
    previous: Snapshot['manifest'] | null
  ): ArtifactRef[] {
    const prevSet = new Set(
      previous ? this.collectRefs(previous).map(artifactRefId) : []
    );
    return this.collectRefs(manifest).filter(
      (ref) => !prevSet.has(artifactRefId(ref))
    );
  }

  async applyRelease(
    workspaceId: string,
    release: number,
    ctx: SyncContext
  ): Promise<boolean> {
    const manifest = await this.opts.client.fetchManifest(
      ctx,
      workspaceId,
      release
    );
    if (!manifest) return false;
    const previous = this.snapshots.get(workspaceId) ?? null;
    const prevManifest = previous?.manifest ?? null;
    const refs = this.refsNeedingFetch(manifest, prevManifest);
    let fetched: Record<string, any> | null = {};
    if (refs.length > 0) {
      fetched = await this.opts.client.fetchArtifactsBatch(
        ctx,
        workspaceId,
        refs
      );
      if (!fetched) return false;
    }
    // Store all new artifacts before swapping.
    for (const ref of refs) {
      const key = artifactRefId(ref);
      await this.opts.store.set(
        artifactKey(ref.type, ref.id, ref.version),
        fetched![key]
      );
    }
    await this.opts.store.set(manifestKey(workspaceId, release), manifest);
    const now = this.now();
    this.snapshots.set(workspaceId, {
      release,
      manifest,
      lastCheckedAt: now,
    });
    return true;
  }

  async ensureFresh(workspaceId: string, ctx: SyncContext): Promise<void> {
    const snapshot = this.snapshots.get(workspaceId);
    if (!snapshot) return;
    if (this.now() - snapshot.lastCheckedAt < this.opts.pollIntervalMs) return;
    try {
      const releases = await this.opts.client.fetchReleases(ctx, [workspaceId]);
      const remote = releases[workspaceId];
      if (typeof remote === 'number' && remote > snapshot.release) {
        await this.applyRelease(workspaceId, remote, ctx);
      } else {
        snapshot.lastCheckedAt = this.now();
      }
    } catch {
      // keep stale snapshot; retry next tick
      snapshot.lastCheckedAt = this.now();
    }
  }

  async pollDue(ctx: SyncContext): Promise<void> {
    const due = Array.from(this.snapshots.entries())
      .filter(
        ([, snap]) =>
          this.now() - snap.lastCheckedAt >= this.opts.pollIntervalMs
      )
      .map(([ws]) => ws);
    if (!due.length) return;
    try {
      const releases = await this.opts.client.fetchReleases(ctx, due);
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        if (!snap) continue;
        const remote = releases[ws];
        if (typeof remote === 'number' && remote > snap.release) {
          await this.applyRelease(ws, remote, ctx);
        } else {
          snap.lastCheckedAt = this.now();
        }
      }
    } catch {
      for (const ws of due) {
        const snap = this.snapshots.get(ws);
        if (snap) snap.lastCheckedAt = this.now();
      }
    }
  }
}
