import { ConfigArtifact, EnforcementsArtifact, KeyArtifact } from './artifacts';
import { convertKeysToCamelCase, CONFIG_KEYS_TO_PRESERVE } from './config';
import { resolveProviderSlugs, type ProviderLookup } from './envelope';

export function collectProviderSlugs(config: Record<string, any>): string[] {
  const out: string[] = [];
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.provider === 'string' && node.provider.startsWith('@')) {
      out.push(node.provider.slice(1));
    }
    if (Array.isArray(node.targets)) {
      node.targets.forEach(visit);
    }
  };
  visit(config);
  return out;
}

export async function compileConfigArtifact(input: {
  workspaceId: string;
  configId: string;
  artifactVersion: number;
  config: Record<string, any>;
  providerLookup: ProviderLookup;
}): Promise<ConfigArtifact> {
  const resolved = await resolveProviderSlugs(
    input.config,
    input.providerLookup
  );
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    configId: input.configId,
    artifactVersion: input.artifactVersion,
    config: convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE),
  };
}

export function compileKeyArtifact(input: {
  workspaceId: string;
  keyId: string;
  artifactVersion: number;
  status: 'active' | 'revoked';
  scopes?: string[];
  defaultConfigId?: string | null;
  expiresAt?: string | null;
  policies?: { rateLimits: any[]; usageLimits: any[] };
}): KeyArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    keyId: input.keyId,
    artifactVersion: input.artifactVersion,
    status: input.status,
    scopes: input.scopes ?? [],
    defaultConfigId: input.defaultConfigId ?? null,
    expiresAt: input.expiresAt ?? null,
    policies: input.policies ?? { rateLimits: [], usageLimits: [] },
  };
}

export function compileEnforcementsArtifact(input: {
  workspaceId: string;
  artifactVersion: number;
  enforcements?: Record<string, any>;
}): EnforcementsArtifact {
  return {
    schemaVersion: 1,
    workspaceId: input.workspaceId,
    artifactVersion: input.artifactVersion,
    enforcements: input.enforcements ?? {},
  };
}
