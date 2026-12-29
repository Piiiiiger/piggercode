import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

const {
  handleServiceRepairCliCommandMock,
  runDoctorCommandMock,
  findServiceAndSessionProcessesMock,
  endProcessesMock,
  isInteractiveTerminalMock,
  promptInputMock,
} = vi.hoisted(() => ({
  handleServiceRepairCliCommandMock: vi.fn(async () => undefined),
  runDoctorCommandMock: vi.fn(async () => undefined),
  findServiceAndSessionProcessesMock: vi.fn(),
  endProcessesMock: vi.fn(),
  isInteractiveTerminalMock: vi.fn(() => true),
  promptInputMock: vi.fn(async () => ''),
}));

vi.mock('./serviceRepair/handleServiceRepairCliCommand', () => ({
  handleServiceRepairCliCommand: handleServiceRepairCliCommandMock,
}));

vi.mock('@/ui/doctor', () => ({
  runDoctorCommand: runDoctorCommandMock,
}));

// The processes of the computer these tests run on.
vi.mock('@/daemon/doctor', () => ({
  findServiceAndSessionProcesses: findServiceAndSessionProcessesMock,
  endProcesses: endProcessesMock,
}));

vi.mock('@/terminal/prompts/promptInput', () => ({
  isInteractiveTerminal: isInteractiveTerminalMock,
  promptInput: promptInputMock,
}));

import { handleDoctorCliCommand } from './doctor';

const run = async (...args: string[]) =>
  await handleDoctorCliCommand({ args: ['doctor', ...args], rawArgv: ['piggercode', 'doctor', ...args], terminalRuntime: null });

describe('doctor command routing', () => {
  it('routes doctor repair through the bounded repair handler', async () => {
    await run('repair', '--yes');

    expect(handleServiceRepairCliCommandMock).toHaveBeenCalledWith({
      argv: ['repair', '--yes'],
      commandPath: 'piggercode doctor',
    });
    expect(runDoctorCommandMock).not.toHaveBeenCalled();
  });
});

describe('doctor clean', () => {
  const service = { pid: 101, command: 'piggercode daemon start-sync', fingerprint: 'f1' };
  const session = { pid: 102, command: 'piggercode claude --started-by daemon', fingerprint: 'f2' };
  let output: ReturnType<typeof captureConsoleText>;

  beforeEach(() => {
    process.exitCode = undefined;
    output = captureConsoleText();
    findServiceAndSessionProcessesMock.mockReset().mockResolvedValue([service, session]);
    endProcessesMock.mockReset().mockImplementation(async (processes) => ({ ended: processes, left: [] }));
    isInteractiveTerminalMock.mockReset().mockReturnValue(true);
    promptInputMock.mockReset().mockResolvedValue('');
  });

  afterEach(() => {
    process.exitCode = undefined;
    output.restore();
  });

  it('ends nothing unless told to, after showing what it would end', async () => {
    promptInputMock.mockImplementation(async () => {
      expect(output.text()).toContain('PID 101');
      expect(output.text()).toContain('PID 102');
      expect(output.text()).toContain('every session');
      return '';
    });
    await run('clean');

    expect(promptInputMock).toHaveBeenCalledOnce();
    expect(endProcessesMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('ends exactly what it showed, once confirmed', async () => {
    promptInputMock.mockResolvedValue('y');
    await run('clean');

    expect(findServiceAndSessionProcessesMock).toHaveBeenCalledOnce();
    expect(endProcessesMock).toHaveBeenCalledExactlyOnceWith([service, session]);
    expect(process.exitCode).toBeUndefined();
  });

  it('refuses where nobody can be asked, unless --yes was given', async () => {
    isInteractiveTerminalMock.mockReturnValue(false);
    await run('clean');
    expect(endProcessesMock).not.toHaveBeenCalled();
    expect(output.text()).toContain('--yes');
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    await run('clean', '--yes');
    expect(endProcessesMock).toHaveBeenCalledOnce();
    expect(promptInputMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it('names what it could not end, and fails', async () => {
    endProcessesMock.mockResolvedValue({ ended: [service], left: [{ process: session, reason: 'it did not end' }] });
    await run('clean', '--yes');

    expect(output.text()).toMatch(/PID 102.*it did not end/su);
    expect(process.exitCode).toBe(1);
  });

  it('has nothing to ask when nothing runs', async () => {
    findServiceAndSessionProcessesMock.mockResolvedValue([]);
    await run('clean');

    expect(promptInputMock).not.toHaveBeenCalled();
    expect(endProcessesMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });
});
