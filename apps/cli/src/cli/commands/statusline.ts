import { homedir } from 'node:os';
import { join } from 'node:path';

import { expandHomeDirPath } from '@piggercode/cli-common/expandHomeDirPath';

import type { CommandContext } from '@/cli/commandRegistry';
import {
  relocateStatuslineProcessCwd,
  runCliStatuslineEntrypoint,
} from '@/terminal/statusline/cliStatuslineEntrypoint';
import {
  installStatuslineIntoLocalConfigs,
  repairManagedStatuslineLocalConfigs,
  resolveCliStatuslineProcessSpec,
} from '@/terminal/statusline/resolveStatuslineLaunch';

export async function handleStatuslineCliCommand(context: CommandContext): Promise<void> {
  const sub = context.args[1]?.trim() ?? 'setup';

  if (sub === 'claude' || sub === 'agy' || sub === 'codex' || sub === '__refresh-claude-quota' || sub === '__refresh-panel-snapshot') {
    const relocatedArgs = relocateStatuslineProcessCwd(context.args.slice(1));
    await runCliStatuslineEntrypoint(relocatedArgs);
    return;
  }

  if (sub === '--help' || sub === '-h' || sub === 'help') {
    console.log([
      'Usage: piggercode statusline [setup | repair | claude | codex | agy]',
      '',
      'Commands:',
      '  setup   Configure Claude Code, Codex, and Antigravity CLI to use the built-in PiggerCode status panel',
      '  repair  Migrate stale version-pinned PiggerCode statusline entries to the upgrade-safe launcher',
      '  claude  Render Claude Code status panel from stdin JSON',
      '  agy     Render Antigravity CLI status panel from stdin JSON',
      '  codex   Run Codex status_line_provider stdio MCP server',
    ].join('\n'));
    return;
  }

  if (sub === 'repair') {
    const home = homedir();
    const rawClaudeDir = process.env.CLAUDE_CONFIG_DIR?.trim();
    const rawCodexHome = process.env.CODEX_HOME?.trim();
    const report = repairManagedStatuslineLocalConfigs({
      homeDir: home,
      claudeConfigDir: (rawClaudeDir ? expandHomeDirPath(rawClaudeDir, process.env) : '') || join(home, '.claude'),
      codexHome: (rawCodexHome ? expandHomeDirPath(rawCodexHome, process.env) : '') || join(home, '.codex'),
      processEnv: process.env,
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (sub !== 'setup' && sub !== 'install') {
    throw new Error(`Unknown statusline subcommand '${sub}'. Run 'piggercode statusline --help'.`);
  }

  const [claudeSpec, agySpec, codexSpec] = await Promise.all([
    resolveCliStatuslineProcessSpec('claude'),
    resolveCliStatuslineProcessSpec('agy'),
    resolveCliStatuslineProcessSpec('codex'),
  ]);

  if (!claudeSpec || !agySpec || !codexSpec) {
    throw new Error('Could not resolve the built-in PiggerCode statusline runtime entrypoint.');
  }

  const home = homedir();
  const rawClaudeDir = process.env.CLAUDE_CONFIG_DIR?.trim();
  const rawCodexHome = process.env.CODEX_HOME?.trim();
  const report = installStatuslineIntoLocalConfigs({
    claudeSpec,
    agySpec,
    codexSpec,
    homeDir: home,
    claudeConfigDir: (rawClaudeDir ? expandHomeDirPath(rawClaudeDir, process.env) : '') || join(home, '.claude'),
    codexHome: (rawCodexHome ? expandHomeDirPath(rawCodexHome, process.env) : '') || join(home, '.codex'),
  });

  console.log(JSON.stringify(report, null, 2));
}
