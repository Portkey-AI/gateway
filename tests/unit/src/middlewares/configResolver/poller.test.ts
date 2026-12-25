import { startWorkspacePoller } from '../../../../../src/middlewares/configResolver/poller';

describe('startWorkspacePoller', () => {
  it('calls pollDue on interval and stops cleanly', async () => {
    jest.useFakeTimers();
    const pollDue = jest.fn().mockResolvedValue(undefined);
    const stop = startWorkspacePoller({
      syncer: { pollDue } as any,
      ctx: { baseUrl: 'http://cs.local' },
      intervalMs: 1000,
    });
    jest.advanceTimersByTime(2500);
    expect(pollDue).toHaveBeenCalledTimes(2);
    stop();
    jest.advanceTimersByTime(3000);
    expect(pollDue).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });
});
