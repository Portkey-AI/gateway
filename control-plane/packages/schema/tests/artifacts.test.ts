import {
  artifactRedisKey,
  manifestRedisKey,
  releaseRedisKey,
  artifactRefId,
} from '../src/artifacts';

describe('artifact keys', () => {
  it('builds redis keys', () => {
    expect(artifactRedisKey('cfg', 'c1', 3)).toBe('artifact:cfg:c1@3');
    expect(artifactRedisKey('key', 'k1', 2)).toBe('artifact:key:k1@2');
    expect(artifactRedisKey('enf', 'ws1', 5)).toBe('artifact:enf:ws1@5');
    expect(manifestRedisKey('ws1', 5)).toBe('manifest:ws1:5');
    expect(releaseRedisKey('ws1')).toBe('release:ws1');
    expect(artifactRefId({ type: 'cfg', id: 'c1', version: 3 })).toBe(
      'cfg:c1:3'
    );
  });
});
