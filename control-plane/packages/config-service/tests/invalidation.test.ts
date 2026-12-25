describe('config-service invalidation', () => {
  it('exports a channel name and subscriber', async () => {
    const mod = await import('../src/invalidation');
    expect(mod.INVALIDATION_CHANNEL).toBe('config:invalidate');
    expect(typeof mod.subscribeInvalidations).toBe('function');
  });
});
