import { createHmac, timingSafeEqual } from 'crypto';
import { Context } from 'hono';

export interface AdminClaims {
  orgId: string;
  workspaceId: string;
  role: 'org_admin' | 'workspace_manager' | 'member';
}

export type AdminEnv = {
  Variables: {
    auth: AdminClaims;
  };
};

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function signHs256(payload: Record<string, any>, secret: string): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify(payload));
  const data = `${header}.${body}`;
  const signature = createHmac('sha256', secret)
    .update(data)
    .digest('base64url');
  return `${data}.${signature}`;
}

function verifyHs256(token: string, secret: string): Record<string, any> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const [header, body, signature] = parts;
  const expected = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  const providedBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expected);
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new Error('invalid signature');
  }
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (payload.exp && Date.now() >= payload.exp * 1000) {
    throw new Error('expired token');
  }
  return payload;
}

export async function signAdminToken(
  claims: AdminClaims,
  overrideSecret?: string
): Promise<string> {
  const secret = overrideSecret ?? process.env.ADMIN_JWT_SECRET;
  if (!secret) throw new Error('ADMIN_JWT_SECRET is not set');
  const now = Math.floor(Date.now() / 1000);
  return signHs256({ ...claims, iat: now, exp: now + 3600 }, secret);
}

export async function adminAuthMiddleware(c: Context<AdminEnv>, next: any) {
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) {
    return c.json({ error: 'unauthorized' }, 401);
  }
  try {
    const secret = process.env.ADMIN_JWT_SECRET;
    if (!secret) throw new Error('ADMIN_JWT_SECRET is not set');
    const payload = verifyHs256(token, secret);
    c.set('auth', {
      orgId: payload.orgId,
      workspaceId: payload.workspaceId,
      role: payload.role,
    } as AdminClaims);
    await next();
  } catch {
    return c.json({ error: 'unauthorized' }, 401);
  }
}
