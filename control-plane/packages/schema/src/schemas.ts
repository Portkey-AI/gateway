import { z } from 'zod';

export const providerCreateSchema = z.object({
  slug: z.string().min(1),
  provider_type: z.string().min(1),
  credentials: z.record(z.any()).default({}),
  model_access: z.record(z.any()).default({}),
  status: z.enum(['active', 'disabled']).default('active'),
});

export const providerUpdateSchema = providerCreateSchema.partial();

export const configCreateSchema = z.object({
  slug: z.string().min(1),
  name: z.string().optional(),
  config: z.record(z.any()),
  is_default: z.boolean().optional(),
});

export const configUpdateSchema = z.object({
  name: z.string().optional(),
  config: z.record(z.any()).optional(),
  is_default: z.boolean().optional(),
});

export const apiKeyCreateSchema = z.object({
  name: z.string().min(1),
  scopes: z.array(z.string()).default([]),
  default_config_id: z.string().uuid().optional(),
  expires_at: z.string().datetime().optional(),
});

export const apiKeyUpdateSchema = z.object({
  name: z.string().min(1).optional(),
  scopes: z.array(z.string()).optional(),
  default_config_id: z.string().uuid().nullable().optional(),
  status: z.enum(['active', 'revoked']).optional(),
  expires_at: z.string().datetime().nullable().optional(),
});
