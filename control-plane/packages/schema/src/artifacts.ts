export type ArtifactType = 'cfg' | 'key' | 'enf';

export interface ArtifactRef {
  type: ArtifactType;
  id: string;
  version: number;
}

export interface ConfigArtifact {
  schemaVersion: 1;
  workspaceId: string;
  configId: string;
  artifactVersion: number;
  config: Record<string, any>;
}

export interface KeyArtifact {
  schemaVersion: 1;
  workspaceId: string;
  keyId: string;
  artifactVersion: number;
  status: 'active' | 'revoked';
  scopes: string[];
  defaultConfigId: string | null;
  expiresAt: string | null;
  policies: { rateLimits: any[]; usageLimits: any[] };
}

export interface EnforcementsArtifact {
  schemaVersion: 1;
  workspaceId: string;
  artifactVersion: number;
  enforcements: Record<string, any>;
}

export interface WorkspaceManifest {
  workspaceId: string;
  release: number;
  configs: Record<string, number>;
  keys: Record<string, number>;
  enforcements: number | null;
}

export function artifactRedisKey(
  type: ArtifactType,
  id: string,
  version: number
): string {
  return `artifact:${type}:${id}@${version}`;
}

export function manifestRedisKey(workspaceId: string, release: number): string {
  return `manifest:${workspaceId}:${release}`;
}

export function releaseRedisKey(workspaceId: string): string {
  return `release:${workspaceId}`;
}

export function artifactRefId(ref: ArtifactRef): string {
  return `${ref.type}:${ref.id}:${ref.version}`;
}
