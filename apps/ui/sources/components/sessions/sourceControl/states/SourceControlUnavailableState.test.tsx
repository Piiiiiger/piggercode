import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { SCM_OPERATION_ERROR_CODES } from '@piggercode/protocol';
import { RPC_ERROR_MESSAGES } from '@piggercode/protocol/rpc';
import type { ScmFailure } from '@/scm/operations/scmFailure';
import { installSourceControlStateCommonModuleMocks } from './sourceControlStateTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installSourceControlStateCommonModuleMocks();

vi.mock('@expo/vector-icons', () => ({
  Octicons: 'Octicons',
}));

vi.mock('@/components/ui/buttons/RoundButton', () => ({
  RoundButton: (props: any) => React.createElement('RoundButton', props),
}));

vi.mock('@/constants/Typography', () => ({
  Typography: { default: () => ({}) },
}));

describe('SourceControlUnavailableState', () => {
  async function readTexts(failure: ScmFailure): Promise<unknown[]> {
    const { SourceControlUnavailableState } = await import('./SourceControlUnavailableState');
    const screen = await renderScreen(<SourceControlUnavailableState failure={failure} />);
    return screen.findAllByType('Text').map((node) => node.props.children);
  }

  it('says the computer is away when nothing took the call', async () => {
    expect(await readTexts({ error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE })).toEqual(['common.error', 'errors.daemonUnavailableBody']);
  });

  it('says the command line program is too old when it does not know the call', async () => {
    expect(await readTexts({
      errorCode: SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED,
      error: RPC_ERROR_MESSAGES.METHOD_NOT_FOUND,
    })).toEqual(['common.error', 'errors.machineOutdated']);
  });

  it('says the reason the computer names', async () => {
    expect(await readTexts({
      errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
      error: 'Remote commands are off on that computer.',
      failureReason: { code: 'shared_computer_commands_off' },
    })).toEqual(['common.error', 'failureReasons.shared_computer_commands_off']);
  });

  it('shows a plain sentence of the computer below, but not the raw output of a command', async () => {
    expect(await readTexts({ error: 'The disk is asleep' })).toEqual(['common.error', 'errors.tryAgain', 'The disk is asleep']);
    expect(await readTexts({ error: 'fatal: not a git repository' })).toEqual(['common.error', 'errors.tryAgain']);
  });
});
