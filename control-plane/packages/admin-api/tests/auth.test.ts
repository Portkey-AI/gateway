import { createAdminApp } from '../src/app';
import { signAdminToken } from '../src/auth';

describe('admin auth', () => {
  beforeAll(() => {
    process.env.ADMIN_JWT_SECRET = 'test-secret';
  });

  const app = createAdminApp({ pool: { query: async () => ({ rows: [] }) } });

  it('rejects missing token', async () => {
    const res = await app.request('/v1/admin/me');
    expect(res.status).toBe(401);
  });

  it('accepts a valid token and exposes claims', async () => {
    const token = await signAdminToken({
      orgId: 'org-1',
      workspaceId: 'ws-1',
      role: 'org_admin',
    });
    const res = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.auth).toEqual({
      orgId: 'org-1',
      workspaceId: 'ws-1',
      role: 'org_admin',
    });
  });

  it('rejects a token signed with wrong secret', async () => {
    const token = await signAdminToken(
      { orgId: 'o', workspaceId: 'w', role: 'member' },
      'wrong'
    );
    const res = await app.request('/v1/admin/me', {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });
});
