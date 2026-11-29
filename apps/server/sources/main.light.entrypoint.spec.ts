import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  initializeServerSentry: vi.fn(),
  registerProcessHandlers: vi.fn(),
  startServer: vi.fn(async () => {}),
}));

vi.mock('@/app/monitoring/sentry', () => ({
  initializeServerSentry: mocks.initializeServerSentry,
}));
vi.mock('@/utils/process/processHandlers', () => ({
  registerProcessHandlers: mocks.registerProcessHandlers,
}));
vi.mock('@/startServer', () => ({
  startServer: mocks.startServer,
}));

describe('main.light entrypoint', () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('starts the light server when the executable entrypoint is evaluated', async () => {
    await import('./main.light');

    await vi.waitFor(() => {
      expect(mocks.startServer).toHaveBeenCalledWith('light');
    });
  });

  it('exits non-zero when startServer resolves after a fatal handler marked process.exitCode', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined as never) as any);
    mocks.startServer.mockImplementationOnce(async () => {
      process.exitCode = 1;
    });

    await import('./main.light');

    await vi.waitFor(() => {
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });
});
