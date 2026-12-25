import chalk from 'chalk';
import { randomUUID } from 'node:crypto';

import { startCliSession, type CliSessionStartFailure } from '@/cli/sessionStart/startCliSession';
import { tryHandleApprovalRequestCreated } from '@/cli/commands/session/shared/tryHandleApprovalRequestCreated';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import type { Credentials } from '@/persistence';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { promptSecret } from '@/terminal/prompts/promptSecret';

import { parseSessionCreateSpawnOptions } from './create/parseSessionCreateSpawnOptions';

const ENVELOPE_KIND = 'session_create';

export async function cmdSessionCreate(
  argv: string[],
  deps: Readonly<{ readCredentialsFn: () => Promise<Credentials | null> }>,
): Promise<void> {
  const json = wantsJson(argv);
  const { start, spawnAttemptId, resumeSpawnAttempt } = parseSessionCreateSpawnOptions(argv);
  const attemptId = spawnAttemptId ?? randomUUID();

  const result = await startCliSession({
    start,
    attemptId,
    resumeAttempt: resumeSpawnAttempt,
    signIn: async () => {
      const credentials = await deps.readCredentialsFn();
      if (credentials) return credentials;
      throw Object.assign(new Error('Not signed in. Run "piggercode auth login" first.'), { code: 'not_authenticated' });
    },
    promptSecretFn: !json && isInteractiveTerminal() ? promptSecret : null,
  });

  if (result.kind === 'approval_requested') {
    await tryHandleApprovalRequestCreated({ envelopeKind: ENVELOPE_KIND, json, result: result.request });
    return;
  }
  if (result.kind === 'failed') {
    await reportFailure({ failure: result, attemptId, json });
    return;
  }
  if (json) {
    await printJsonEnvelope({ ok: true, kind: ENVELOPE_KIND, data: { session: result.session, created: result.created } });
    return;
  }
  console.log(chalk.green('✓'), 'session created');
  await writeJsonStdout({ created: true, session: result.session }, { pretty: true });
}

async function reportFailure(params: Readonly<{
  failure: CliSessionStartFailure;
  attemptId: string;
  json: boolean;
}>): Promise<void> {
  const { code, message, candidates, details, host, outcomeUnknown } = params.failure;
  if (params.json) {
    await printJsonEnvelope({
      ok: false,
      kind: ENVELOPE_KIND,
      error: {
        code,
        ...(message ? { message } : {}),
        ...(candidates ? { candidates } : {}),
        ...(details !== undefined ? { details } : {}),
        ...(host ? { host } : {}),
        ...(outcomeUnknown ? { spawnAttemptId: params.attemptId } : {}),
      },
    });
    return;
  }
  const retryHint = outcomeUnknown
    ? ` Retry with --spawn-attempt-id ${params.attemptId} --resume-spawn-attempt.`
    : '';
  throw Object.assign(new Error(`${message ?? code}${retryHint}`), {
    code,
    ...(details !== undefined ? { details } : {}),
  });
}
