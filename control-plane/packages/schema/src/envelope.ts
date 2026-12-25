import {
  ConfigEnvelope,
  convertKeysToCamelCase,
  CONFIG_KEYS_TO_PRESERVE,
} from './config';

export type ProviderLookup = (
  slug: string
) => Promise<{ providerType: string; credentials: Record<string, any> } | null>;

export async function resolveProviderSlugs(
  config: Record<string, any>,
  lookup: ProviderLookup
): Promise<Record<string, any>> {
  const node = { ...config };
  if (typeof node.provider === 'string' && node.provider.startsWith('@')) {
    const slug = node.provider.slice(1);
    const found = await lookup(slug);
    if (found) {
      const { provider, ...rest } = node;
      Object.assign(node, found.credentials, rest, {
        provider: found.providerType,
      });
    }
  }
  if (Array.isArray(node.targets)) {
    node.targets = await Promise.all(
      node.targets.map((t: any) => resolveProviderSlugs(t, lookup))
    );
  }
  return node;
}

export interface BuildEnvelopeInput {
  workspaceId: string;
  configId: string | null;
  configVersion: number | null;
  config: Record<string, any>;
  enforcements?: Record<string, any>;
  policies?: { rateLimits: any[]; usageLimits: any[] };
  apiKey?: ConfigEnvelope['apiKey'];
  providerLookup: ProviderLookup;
}

export async function buildEnvelope(
  input: BuildEnvelopeInput
): Promise<ConfigEnvelope> {
  const resolved = await resolveProviderSlugs(
    input.config,
    input.providerLookup
  );
  const camel = convertKeysToCamelCase(resolved, CONFIG_KEYS_TO_PRESERVE);
  const etag =
    input.configId && input.configVersion !== null
      ? `${input.configId}:${input.configVersion}`
      : 'inline';
  return {
    version: 1,
    workspaceId: input.workspaceId,
    configId: input.configId,
    configVersion: input.configVersion,
    etag,
    config: camel,
    enforcements: input.enforcements ?? {},
    policies: input.policies ?? { rateLimits: [], usageLimits: [] },
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
  };
}
