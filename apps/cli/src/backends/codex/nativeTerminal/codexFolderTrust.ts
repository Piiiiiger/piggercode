import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { parse, type TomlTable, type TomlValue } from 'smol-toml';

import { withConnectedServiceStateSharingLocks } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingLock';
import { readConnectedServiceStateSharingManifest } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';
import { findCheckoutRoot, findMainCheckoutOfWorktree, inspectGitCheckoutIdentity } from '@/scm/backends/git/checkoutIdentity';
import { logger } from '@/ui/logger';
import { writeFileAtomicPreservingSymlink } from '@/utils/fs/writeFileAtomicPreservingSymlink';
import { resolveConfiguredCodexConfigTomlPath } from '../utils/resolveConfiguredCodexHome';

/**
 * Codex asks once whether to trust a folder and keeps the answer in its home's config.toml. An account's home gets that
 * file anew from the user's own at every start, so an answer given there has to go into the user's own to last.
 *
 * Call it before Codex starts in the account's home, and what it returns once Codex shows its main screen: an answer
 * given in between, about the session's folder, then goes into the user's config as Codex wrote it.
 */
export async function watchCodexFolderTrust(params: Readonly<{
  accountCodexHome: string;
  /** The session's folder, where Codex runs. */
  directory: string;
}>): Promise<() => Promise<void>> {
  const accountConfigPath = join(params.accountCodexHome, 'config.toml');
  const before = await readConfig(accountConfigPath).then(({ config }) => readTrustLevels(config)).catch((error: unknown) => {
    logger.infoFile('[codex-terminal] Could not read which folders the account\'s Codex config trusts', error);
    return null;
  });
  if (!before) return async () => {};

  const remember = async (): Promise<void> => {
    const { config } = await readConfig(accountConfigPath);
    const given = [...readTrustLevels(config)].filter(([folder]) => !before.has(folder));
    if (given.length === 0) return;
    // The account's home serves its other sessions too: each keeps the answer about its own folder.
    const asked = await foldersCodexAsksAbout(params.directory);
    const answers = given.filter(([folder]) => asked.has(folder));
    if (answers.length === 0) return;
    const { configSourceHome } = await readConnectedServiceStateSharingManifest(params.accountCodexHome);
    if (!configSourceHome) {
      logger.infoFile('[codex-terminal] The answer about trusting the folder stays in the account\'s own Codex config: that is not made from the user\'s');
      return;
    }
    await withConnectedServiceStateSharingLocks([configSourceHome], async () => {
      for (const [folder, trustLevel] of answers) await addTrustLevel(join(configSourceHome, 'config.toml'), folder, trustLevel);
    }, { providerId: 'codex' });
  };
  return async () => {
    await remember().catch((error: unknown) => {
      logger.infoFile('[codex-terminal] Could not keep the answer about trusting the folder: Codex will ask again', error);
    });
  };
}

/**
 * Whether the user has told Codex that they trust this folder; the answers given in sessions on an account are in the
 * user's own config too (above). Codex goes by where a folder really is. The answer about the folder itself decides,
 * then the one about its Git checkout, then in a linked worktree the one about the repository. No other folder around
 * it counts: the home folder is easily trusted.
 */
export async function isFolderTrustedInCodex(directory: string): Promise<boolean> {
  try {
    const folder = await realpath(directory);
    const checkoutRoot = await findCheckoutRoot(folder);
    const repository = checkoutRoot && await findMainCheckoutOfWorktree(checkoutRoot);
    const { config } = await readConfig(resolveConfiguredCodexConfigTomlPath(process.env));
    const answers = readTrustLevels(config);
    return [folder, checkoutRoot, repository].map((asked) => asked && answers.get(asked)).find(Boolean) === 'trusted';
  } catch {
    // No answer that can be read, or no such folder: not trusted.
    return false;
  }
}

async function addTrustLevel(configPath: string, folder: string, trustLevel: string): Promise<void> {
  const { raw, config } = await readConfig(configPath);
  // Decided in the user's own config meanwhile.
  if (readTrustLevels(config).has(folder)) return;
  const table = `[projects.${JSON.stringify(folder)}]\ntrust_level = ${JSON.stringify(trustLevel)}\n`;
  const next = raw.trim() ? `${raw.replace(/\n?$/, '\n')}\n${table}` : table;
  const expected = { ...config, projects: { ...asTable(config.projects), [folder]: { trust_level: trustLevel } } };
  // Only ever adds to the user's file. One that cannot take it as a table of its own (`projects = { … }`) stays as it is.
  if (!isDeepStrictEqual(toPlain(parse(next)), toPlain(expected))) throw new Error(`Adding a trusted folder would change more of ${configPath}`);
  if (!writeFileAtomicPreservingSymlink(configPath, next, 0o600)) throw new Error(`Could not write ${configPath}`);
}

/** The folders Codex may ask about: the session's, its Git checkout's and, in a linked worktree, the repository's. */
async function foldersCodexAsksAbout(directory: string): Promise<ReadonlySet<string>> {
  const folders = [directory];
  const checkout = await inspectGitCheckoutIdentity({ cwd: directory });
  if (checkout) {
    folders.push(checkout.worktreePath);
    // The folder around a bare repository holds more than the repository.
    if (basename(checkout.commonDirPath) === '.git') folders.push(dirname(checkout.commonDirPath));
  }
  const real = await Promise.all(folders.map(async (folder) => await realpath(folder).catch(() => folder)));
  return new Set([...folders, ...real]);
}

async function readConfig(configPath: string): Promise<Readonly<{ raw: string; config: TomlTable }>> {
  try {
    const raw = await readFile(configPath, 'utf8');
    return { raw, config: parse(raw) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { raw: '', config: {} };
    throw error;
  }
}

function readTrustLevels(config: TomlTable): Map<string, string> {
  const levels = new Map<string, string>();
  for (const [folder, project] of Object.entries(asTable(config.projects))) {
    const trustLevel = asTable(project).trust_level;
    if (typeof trustLevel === 'string') levels.set(folder, trustLevel);
  }
  return levels;
}

/** Without the parser's own object prototypes, for comparing. */
function toPlain(value: TomlTable): unknown {
  return JSON.parse(JSON.stringify(value));
}

function asTable(value: TomlValue | undefined): TomlTable {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as TomlTable : {};
}
