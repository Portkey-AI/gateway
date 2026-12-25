import { encryptJson, decryptJson } from '../src/crypto';

describe('crypto', () => {
  beforeAll(() => {
    process.env.CONTROL_PLANE_ENCRYPTION_KEY = 'test-key';
  });

  it('round-trips JSON', () => {
    const blob = encryptJson({ api_key: 'sk-secret' });
    expect(blob).not.toContain('sk-secret');
    expect(decryptJson(blob)).toEqual({ api_key: 'sk-secret' });
  });

  it('fails to decrypt tampered blob', () => {
    const blob = encryptJson({ a: 1 });
    const [iv, tag, ct] = blob.split('.');
    const tampered = [iv, tag, (ct[0] === 'A' ? 'B' : 'A') + ct.slice(1)].join(
      '.'
    );
    expect(() => decryptJson(tampered)).toThrow();
  });
});
