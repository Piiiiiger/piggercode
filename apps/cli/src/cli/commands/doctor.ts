import chalk from 'chalk';

import { dim, fail, ok } from '@piggercode/cli-common/output';

import type { CommandContext } from '@/cli/commandRegistry';
import { writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { endProcesses, findServiceAndSessionProcesses } from '@/daemon/doctor';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { runDoctorCommand } from '@/ui/doctor';
import { buildDoctorSnapshot } from '@/ui/doctorSnapshot';
import { handleServiceRepairCliCommand } from './serviceRepair/handleServiceRepairCliCommand';

function usage(): string {
  return `
${chalk.bold('piggercode doctor')} - Check and repair PiggerCode on this computer

${chalk.bold('Usage:')}
  piggercode status                 Show system status and recommended repairs
  piggercode doctor [--json]        Show full diagnostics
  piggercode doctor repair [--yes]  Show the recommended repairs and apply them (--yes: without asking)
  piggercode doctor clean [--yes]   End the background service and every session on this computer (--yes: without asking)
`;
}

/** For leftovers that no other command finds any more: it ends whatever PiggerCode runs here, wanted or not. */
async function runDoctorClean(args: readonly string[]): Promise<void> {
  const processes = await findServiceAndSessionProcesses();
  if (processes.length === 0) {
    console.log('No background service and no session is running on this computer.');
    return;
  }

  if (!args.includes('--yes')) {
    console.log('This ends the background service and every session on this computer, including work in progress:');
    for (const { pid, command } of processes) console.log(`  PID ${pid}  ${dim(command)}`);
    console.log('');
    if (!isInteractiveTerminal()) {
      console.error(fail('Nothing was ended. To end them without being asked: piggercode doctor clean --yes'));
      process.exitCode = 1;
      return;
    }
    if (!(await promptConfirmYesNo('End them all?', { default: 'no' }))) {
      console.log('Nothing was ended.');
      return;
    }
  }

  const { ended, left } = await endProcesses(processes);
  if (ended.length > 0) {
    console.log(ok(`Ended ${ended.length === 1 ? '1 process' : `${ended.length} processes`}.`));
    console.log('To start the background service again: piggercode service start');
  }
  for (const { process: remaining, reason } of left) {
    console.error(fail(`PID ${remaining.pid} is still running: ${reason}`));
    process.exitCode = 1;
  }
}

export async function handleDoctorCliCommand(context: CommandContext): Promise<void> {
  const args = context.args;

  if (args[1] === 'help') {
    console.log(usage());
    return;
  }

  if (args[1] === 'repair') {
    await handleServiceRepairCliCommand({
      argv: ['repair', ...args.slice(2)],
      commandPath: 'piggercode doctor',
    });
    return;
  }

  if (args[1] === 'clean') {
    await runDoctorClean(args.slice(2));
    return;
  }

  if (args.includes('--json')) {
    const snapshot = await buildDoctorSnapshot();
    await writeJsonStdout(snapshot, { pretty: true });
    return;
  }

  await runDoctorCommand();
}
