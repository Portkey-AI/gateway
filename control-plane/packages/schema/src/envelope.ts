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
