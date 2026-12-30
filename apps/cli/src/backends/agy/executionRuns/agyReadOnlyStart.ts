import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { resolveHomeDirFromEnvironment } from '@piggercode/cli-common/providers';

import { asRecord } from '@/agent/acp/updates/content';
import { shellQuoteSingle } from '@/agent/auditDiscussion/materializeAuditPromptHook';
import type { McpServerConfig } from '@/agent/core/AgentBackend';
import type { SharedFolderSearchOffer } from '@/agent/executionRuns/sharedFolderSearch/createSharedFolderSearch';
import { SEARCH_SERVER_NAME, SEARCH_TOOL_NAMES } from '@/agent/executionRuns/sharedFolderSearch/searchToolNames';
import { findCheckoutRoot, findMainCheckoutOfWorktree } from '@/scm/backends/git/checkoutIdentity';

import { agyMachineAccounts } from '../accounts/agyMachineAccounts';
import { forbiddenByAgyRules } from './forbiddenByAgyRules';

const AGENT_NAME = 'piggercode-read-only';

/**
 * What a run takes over from the folder agy shares with the Antigravity app: texts for the model. A hook, a plugin or a
 * permission rule in it can let a command out of the sandbox without a question.
 */
const USER_TEXTS = ['GEMINI.md', 'AGENTS.md', 'skills', 'config/GEMINI.md', 'config/AGENTS.md', 'config/skills'] as const;

export type AgyReadOnlyStart = Readonly<{
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  mcpServers: Record<string, McpServerConfig>;
  /** What agy has to know before the first question: the project is not in its workspace. */
  leadIn: string;
  /** Once agy has opened a session: whether it goes by these settings, and not by the user's own. */
  assertUsed: () => Promise<void>;
  cleanup: () => Promise<void>;
}>;

/** A missing file says nothing. One that cannot be read may forbid something, so nothing starts without it. */
async function readUserSettings(path: string): Promise<Record<string, unknown>> {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  if (!text.trim()) return {};
  let settings: unknown;
  try {
    settings = JSON.parse(text);
  } catch {
    // Said below, without the parser's own message: that quotes the file.
  }
  const record = asRecord(settings);
  if (!record) throw new Error(`Antigravity (agy) cannot start: ${path} is not valid JSON.`);
  return record;
}

/**
 * What the user forbids, and what they want to be asked about: a run has nobody to ask. agy takes a relative path from
 * the folders of its workspace. The project is in none of them, so the rule is also written out for `folders`.
 */
function forbiddenBy(permissions: unknown, folders: readonly string[]): string[] {
  const { deny, ask } = asRecord(permissions) ?? {};
  return [deny, ask].flat().filter((rule): rule is string => typeof rule === 'string').flatMap((rule) => {
    const relativePath = /^read_file\(([^/~*].*)\)$/su.exec(rule)?.[1];
    return [rule, ...(relativePath ? folders.map((folder) => `read_file(${join(folder, relativePath)})`) : [])];
  });
}

/** Without a sandbox agy asks about every command, and a refusal ends its turn; on a shared folder a command can hang. */
async function mayRunCommands(sharedFolderReadOnly: boolean): Promise<boolean> {
  if (sharedFolderReadOnly) return false;
  return process.platform !== 'linux' || (await agyMachineAccounts().namespaceSupport()).ok;
}

async function writeAgent(workingDirectory: string, commands: boolean): Promise<void> {
  const folder = join(workingDirectory, '.agents');
  await rm(folder, { recursive: true, force: true });
  await mkdir(join(folder, 'agents'), { recursive: true, mode: 0o700 });
  await writeFile(join(folder, 'agents', `${AGENT_NAME}.md`), [
    '---',
    `name: ${AGENT_NAME}`,
    'description: Reads a project and reports about it.',
    'tools:',
    '  - read_file',
    ...(commands ? ['  - run_command'] : []),
    '  - search_web',
    '---',
    'Report what you find.',
    '',
  ].join('\n'), { mode: 0o600 });
  if (!commands) return;
  // agy tells the model to try a command again outside the sandbox when it fails in it. Asked about that, PiggerCode
  // says no, and agy ends the turn; after a hook's no it goes on. That no also stands against another hook's yes.
  const refusal = JSON.stringify({ decision: 'deny', reason: 'This run is read-only: commands cannot leave the sandbox.' });
  const command = `case "$(cat)" in *'"BypassSandbox":true'*) printf %s ${shellQuoteSingle(refusal)} ;; esac`;
  await writeFile(join(folder, 'hooks.json'), JSON.stringify({
    [AGENT_NAME]: { PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command }] }] },
  }), { mode: 0o600 });
}

/**
 * Settings of its own for one agy process that is to look and change nothing, in a new folder beside agy's working
 * folder. Over ACP agy goes by what the user has allowed for their own sessions, so only what they forbid is kept, and
 * it runs the hooks and MCP servers of its workspace without a question, so the project stays out of that. Its login and
 * its conversations remain where they are.
 */
export async function prepareAgyReadOnlyStart(params: Readonly<{
  projectFolder: string;
  /** Kept for the whole run: agy takes a conversation up again only from the folder it began in. */
  workingDirectory: string;
  /** The home of the login the run is on. */
  loginHome: string;
  sharedFolderReadOnly: boolean;
  sharedFolderSearch?: SharedFolderSearchOffer;
}>): Promise<AgyReadOnlyStart> {
  const userHome = resolveHomeDirFromEnvironment(process.env);
  const userFolder = join(userHome, '.gemini');
  const agyProjectId = await readFile(join(userFolder, 'antigravity-cli', 'cache', 'default_project_id.txt'), 'utf8').catch(() => '');
  const [settings, sharedSettings, agyProject, project, commands] = await Promise.all([
    readUserSettings(join(userFolder, 'antigravity-cli', 'settings.json')),
    readUserSettings(join(userFolder, 'config', 'config.json')),
    readUserSettings(join(userFolder, 'config', 'projects', `${agyProjectId.trim() || 'default-cli-project'}.json`)),
    realpath(params.projectFolder),
    mayRunCommands(params.sharedFolderReadOnly),
  ]);
  const checkout = await findCheckoutRoot(project);
  const repository = checkout && await findMainCheckoutOfWorktree(checkout);
  const folders = [...new Set([project, checkout ?? project])];
  const { permissions, sandboxProxy: _sandboxNetwork, ...otherSettings } = settings;
  const userRules = [
    permissions,
    asRecord(sharedSettings.userSettings)?.globalPermissionGrants,
    asRecord(agyProject.permissionGrants)?.permissionGrants,
  ];
  const deny = [
    ...userRules.flatMap((rules) => forbiddenBy(rules, folders)),
    'write_file(*)',
    ...(commands ? [] : ['command(*)', 'unsandboxed(*)']),
  ];
  const searchUrl = await params.sharedFolderSearch?.start(async () => ({ forbidden: forbiddenByAgyRules(deny, userHome) }));

  const folder = await mkdtemp(join(dirname(params.workingDirectory), 'start-'));
  const cleanup = (): Promise<void> => rm(folder, { recursive: true, force: true });
  try {
    const sharedFolder = join(folder, 'gemini');
    const settingsFolder = join(folder, 'settings');
    const temporaryFolder = join(folder, 'tmp');
    await Promise.all([
      mkdir(join(sharedFolder, 'config'), { recursive: true }),
      mkdir(settingsFolder),
      mkdir(temporaryFolder),
      writeAgent(params.workingDirectory, commands),
    ]);
    await Promise.all([
      ...USER_TEXTS.map(async (name) => {
        const isThere = await access(join(userFolder, name)).then(() => true, () => false);
        if (isThere) await symlink(join(userFolder, name), join(sharedFolder, name));
      }),
      // Else agy takes the hooks, plugins and MCP servers of its older versions over from beside the login.
      writeFile(join(sharedFolder, 'config', '.migrated'), ''),
      writeFile(join(settingsFolder, 'settings.json'), JSON.stringify({
        ...otherSettings,
        // Not left out: agy would then choose a mode in which it decides itself what may leave the sandbox.
        agentMode: '',
        toolPermission: 'proceed-in-sandbox',
        enableTerminalSandbox: true,
        allowNonWorkspaceAccess: false,
        permissions: {
          allow: [
            // The sandbox shows a command only what may be read.
            ...[...folders, ...(repository ? [join(repository, '.git')] : [])].map((path) => `read_file(${path})`),
            ...(searchUrl ? SEARCH_TOOL_NAMES.map((tool) => `mcp(${SEARCH_SERVER_NAME}/${tool})`) : []),
          ],
          deny,
        },
      }), { mode: 0o600 }),
    ]);
    const countFiles = (): Promise<number[]> => Promise.all(
      [settingsFolder, join(sharedFolder, 'config')].map(async (path) => (await readdir(path)).length),
    );
    const ownFiles = await countFiles();
    const loginFolder = join(params.loginHome, '.gemini', 'antigravity-cli');
    return {
      // Each path is relative to the one before it, the first to the home.
      args: [
        `--gemini-dir=${relative(params.loginHome, sharedFolder)}`,
        `--app-data-dir=${relative(sharedFolder, loginFolder)}`,
        `--cli_dir_name=${relative(loginFolder, settingsFolder)}`,
        `--agent=${AGENT_NAME}`,
      ],
      // The one place a command in the sandbox can write to.
      env: { TMPDIR: temporaryFolder },
      mcpServers: searchUrl ? { [SEARCH_SERVER_NAME]: { url: searchUrl } } : {},
      leadIn: [
        `The project of this task is in ${project}. It is not part of your workspace, so nothing of it was loaded: if it has an AGENTS.md or a GEMINI.md, read that first.`,
        'Read files with the read_file tool, by absolute path.',
        commands
          ? `Shell commands run in a sandbox: they can look at the project but not change it, and they have no network. They start in another folder, so begin each with \`cd ${shellQuoteSingle(project)} && \`.`
          : 'There are no shell commands in this task.',
      ].join(' '),
      assertUsed: async () => {
        // agy leaves files of its own in both folders when it opens a session.
        if ((await countFiles()).every((count, index) => count > ownFiles[index]!)) return;
        throw new Error('Antigravity (agy) did not use the settings of a read-only run. Update agy and try again.');
      },
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
