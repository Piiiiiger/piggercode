import { lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

import {
  resolveConnectedServicesProviderStateSharingPolicyV1,
  type AccountSettings,
  type ConnectedServicesProviderStateSharingPolicyV1,
} from '@piggercode/protocol';

import {
  CLAUDE_AUTH_ENV_KEYS,
  CLAUDE_DISABLE_ACCOUNT_DIALOG_ENV_KEY,
  CLAUDE_ROUTING_COMPANION_ENV_KEYS,
  CLAUDE_ROUTING_ENV_KEYS,
} from '@/backends/claude/auth/claudeAuthEnvKeys';
import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';
import { applyConnectedServiceStateSharingDescriptor } from '@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor';
import { withConnectedServiceStateSharingDestinationLock } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingLock';
import {
  readConnectedServiceStateSharingManifest,
  type ConnectedServiceStateSharingSessionFileMappingV1,
  writeConnectedServiceStateSharingManifest,
} from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';
import type { ConnectedServicesMaterializationDiagnostic } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import type {
  ConnectedServiceSessionFileImportDetail,
  ConnectedServiceSessionFileImportRoot,
} from '@/daemon/connectedServices/stateSharing/importConnectedServiceSessionFiles';
import { importConnectedServiceSessionFiles } from '@/daemon/connectedServices/stateSharing/importConnectedServiceSessionFiles';

import { claudeConnectedServiceStateSharingDescriptor } from './claudeConnectedServiceStateSharingDescriptor';
import { materializeClaudeWorkspaceTrust } from './materializeClaudeWorkspaceTrust';

const CLAUDE_CREDENTIAL_HOME_ENTRIES = Object.freeze([
  '.credentials.json',
  'credentials.json',
  'auth.json',
  'accounts',
] as const);

const CLAUDE_SETTINGS_HOME_ENTRIES = ['settings.json', 'settings.local.json'] as const;

/**
 * An account's login goes only to its own provider, whatever the user's own Claude is set to: a settings file for
 * an account names no other login, no other address and nothing the account itself brings (`accountEnvNames`), as
 * its `env` outranks the environment of the process. The models named there go with a change of address.
 */
export function sanitizeClaudeAccountSettingsJson(content: string, accountEnvNames: readonly string[] = []): string {
  if (!content.trim()) return '{}\n';
  let parsed: unknown;
  try {
    // Claude reads a file that begins with a byte order mark; `JSON.parse` does not.
    parsed = JSON.parse(content.replace(/^\uFEFF/u, ''));
  } catch {
    // Nor does Claude take anything from a file it cannot read.
    return content;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return content;
  const { apiKeyHelper, env, ...settings } = parsed as Record<string, unknown>;
  let changed = apiKeyHelper !== undefined;
  let keptEnv = env;
  if (env && typeof env === 'object' && !Array.isArray(env)) {
    const names = Object.keys(env);
    const changesAddress = CLAUDE_ROUTING_ENV_KEYS.some((name) => name in env || accountEnvNames.includes(name));
    const dropped = new Set<string>([
      ...CLAUDE_AUTH_ENV_KEYS,
      ...CLAUDE_ROUTING_ENV_KEYS,
      ...(changesAddress ? CLAUDE_ROUTING_COMPANION_ENV_KEYS : []),
      CLAUDE_DISABLE_ACCOUNT_DIALOG_ENV_KEY,
      ...accountEnvNames,
    ]);
    const kept = names.filter((name) => !dropped.has(name));
    if (kept.length < names.length) {
      changed = true;
      keptEnv = kept.length > 0
        ? Object.fromEntries(kept.map((name) => [name, (env as Record<string, unknown>)[name]]))
        : undefined;
    }
  }
  if (!changed) return content;
  return `${JSON.stringify({ ...settings, ...(keptEnv === undefined ? {} : { env: keptEnv }) }, null, 2)}\n`;
}

type ClaudeStateMode = 'shared' | 'isolated';

export type SyncClaudeConnectedServiceHomeResult = Readonly<{
  providerId: 'claude';
  requestedStateMode: ClaudeStateMode;
  effectiveStateMode: ClaudeStateMode;
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[];
}>;

export function resolveClaudeHomeSharingSettings(
  settingsLike: AccountSettings | Readonly<Record<string, unknown>> | null | undefined,
): ConnectedServicesProviderStateSharingPolicyV1 {
  return resolveConnectedServicesProviderStateSharingPolicyV1(
    settingsLike?.connectedServicesProviderStateSharingSettingsV1,
    'claude',
  );
}

function resolveVendorResumeIdFromImportedClaudeSession(
  detail: ConnectedServiceSessionFileImportDetail,
): string | null {
  for (const path of [detail.relativePath, detail.sourcePath, detail.destinationPath]) {
    const fileName = basename(path);
    if (!fileName.toLowerCase().endsWith('.jsonl')) continue;
    const candidate = fileName.replace(/\.jsonl$/i, '').trim();
    if (!candidate || candidate.includes('/') || candidate.includes('\\')) continue;
    // Rule-A safety: a conflict-suffixed import (`<id>.happier-import-<hash>.jsonl`) is NOT a file
    // Claude's `--resume <id>` will ever read. Mapping it would let `canResumeFromMaterializedState`
    // validate a path the vendor cannot resume from, so only canonical-named destinations map.
    if (basename(detail.destinationPath).toLowerCase() !== `${candidate.toLowerCase()}.jsonl`) return null;
    return candidate;
  }
  return null;
}

async function removeClaudeCredentialEntries(
  targetDir: string,
  opts?: Readonly<{ preserveNativeAuthFiles?: boolean }>,
): Promise<void> {
  for (const entry of CLAUDE_CREDENTIAL_HOME_ENTRIES) {
    // The native-auth owner reconciles this target-owned file separately. Configuration
    // refresh must neither delete it nor import its counterpart from the source home.
    if (opts?.preserveNativeAuthFiles === true && entry === '.credentials.json') continue;
    await rm(join(targetDir, entry), { recursive: true, force: true });
  }
}

function normalizeVendorResumeId(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) return null;
  return trimmed;
}

function normalizeImportRelativePath(path: string): string {
  return path.split(/[\\/]+/).filter(Boolean).join('/');
}

function isSafeImportRelativePath(path: string): boolean {
  if (!path || path.startsWith('/') || path.startsWith('\\')) return false;
  return !path.split('/').includes('..');
}

function resolveClaudeProjectsRootForSessionFile(path: string): string | null {
  let current = dirname(path);
  while (true) {
    if (basename(current) === 'projects') return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function pathExistsAsRegularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

async function readFileMtimeMs(path: string): Promise<number | null> {
  try {
    const fileStat = await stat(path);
    return fileStat.isFile() ? fileStat.mtimeMs : null;
  } catch {
    return null;
  }
}

type ClaudeCandidateSessionImportPlan = Readonly<{
  importRoot: ConnectedServiceSessionFileImportRoot;
  vendorResumeId: string;
  candidateSourcePath: string;
  canonicalDestinationPath: string;
  destinationDir: string;
}>;

async function resolveCandidatePersistedClaudeSessionImportPlan(params: Readonly<{
  candidatePersistedSessionFile?: string | null;
  vendorResumeId?: string | null;
  destinationProjectsRoot: string;
}>): Promise<ClaudeCandidateSessionImportPlan | null> {
  const vendorResumeId = normalizeVendorResumeId(params.vendorResumeId);
  const candidate = typeof params.candidatePersistedSessionFile === 'string'
    ? params.candidatePersistedSessionFile.trim()
    : '';
  if (!vendorResumeId || !candidate) return null;
  if (!isAbsolute(candidate)) return null;
  if (basename(candidate).toLowerCase() !== `${vendorResumeId.toLowerCase()}.jsonl`) return null;
  if (!await pathExistsAsRegularFile(candidate)) return null;
  const sourceRoot = resolveClaudeProjectsRootForSessionFile(candidate);
  if (!sourceRoot) return null;
  const relativePath = normalizeImportRelativePath(relative(sourceRoot, candidate));
  if (!isSafeImportRelativePath(relativePath)) return null;
  const canonicalDestinationPath = join(params.destinationProjectsRoot, ...relativePath.split('/'));
  return {
    importRoot: {
      sourceRoot,
      destinationRoot: params.destinationProjectsRoot,
      includeFile: (candidateRelativePath) =>
        normalizeImportRelativePath(candidateRelativePath) === relativePath,
    },
    vendorResumeId,
    candidateSourcePath: candidate,
    canonicalDestinationPath,
    destinationDir: dirname(canonicalDestinationPath),
  };
}

/**
 * Newest-content-wins reconciliation for `<id>.happier-import-<hash>.jsonl` conflict copies
 * (INC-5): a conflict copy newer than the canonical `<id>.jsonl` is promoted over it (it is the
 * most complete transcript for an append-only vendor jsonl); a stale conflict copy is removed so
 * a Rule-A probe can never validate a divergent file Claude's `--resume <id>` will not read.
 */
async function reconcileClaudeConflictedSessionImports(params: Readonly<{
  destinationDir: string;
  vendorResumeId: string;
  canonicalDestinationPath: string;
}>): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(params.destinationDir);
  } catch {
    return;
  }
  const conflictPrefix = `${params.vendorResumeId.toLowerCase()}.happier-import-`;
  for (const entryName of entries) {
    const lowerName = entryName.toLowerCase();
    if (!lowerName.startsWith(conflictPrefix) || !lowerName.endsWith('.jsonl')) continue;
    const conflictPath = join(params.destinationDir, entryName);
    const conflictMtimeMs = await readFileMtimeMs(conflictPath);
    if (conflictMtimeMs === null) continue;
    const canonicalMtimeMs = await readFileMtimeMs(params.canonicalDestinationPath);
    if (canonicalMtimeMs === null || conflictMtimeMs > canonicalMtimeMs) {
      try {
        await rename(conflictPath, params.canonicalDestinationPath);
      } catch {
        // Keep the conflict copy when promotion fails; the canonical file still wins mappings.
      }
      continue;
    }
    await rm(conflictPath, { force: true });
  }
}

async function importClaudeCandidatePersistedSessionFile(params: Readonly<{
  candidatePersistedSessionFile?: string | null;
  vendorResumeId?: string | null;
  destinationProjectsRoot: string;
}>): Promise<readonly ConnectedServiceStateSharingSessionFileMappingV1[]> {
  const plan = await resolveCandidatePersistedClaudeSessionImportPlan(params);
  if (!plan) return [];
  const canonicalMtimeMs = await readFileMtimeMs(plan.canonicalDestinationPath);
  const candidateMtimeMs = await readFileMtimeMs(plan.candidateSourcePath);
  // Import only when the candidate can win: importing an older divergent copy would only mint a
  // stale conflict file next to a newer canonical jsonl (INC-5).
  if (canonicalMtimeMs === null || (candidateMtimeMs !== null && candidateMtimeMs > canonicalMtimeMs)) {
    await importConnectedServiceSessionFiles({ roots: [plan.importRoot] });
  }
  await reconcileClaudeConflictedSessionImports({
    destinationDir: plan.destinationDir,
    vendorResumeId: plan.vendorResumeId,
    canonicalDestinationPath: plan.canonicalDestinationPath,
  });
  if (!await pathExistsAsRegularFile(plan.canonicalDestinationPath)) return [];
  return [{
    vendorResumeId: plan.vendorResumeId,
    sourcePath: plan.candidateSourcePath,
    destinationPath: plan.canonicalDestinationPath,
    importedAtMs: Date.now(),
    verifiedAtMs: null,
  }];
}

async function mergeClaudeSessionFileMappings(params: Readonly<{
  previousMappings: readonly ConnectedServiceStateSharingSessionFileMappingV1[];
  nextMappings: readonly ConnectedServiceStateSharingSessionFileMappingV1[];
}>): Promise<readonly ConnectedServiceStateSharingSessionFileMappingV1[]> {
  const merged = [...params.nextMappings];
  const seenVendorResumeIds = new Set(params.nextMappings.map((mapping) => mapping.vendorResumeId));
  for (const mapping of params.previousMappings) {
    if (seenVendorResumeIds.has(mapping.vendorResumeId)) continue;
    if (!await pathExistsAsRegularFile(mapping.destinationPath)) continue;
    if (basename(mapping.destinationPath).toLowerCase() !== `${mapping.vendorResumeId.toLowerCase()}.jsonl`) continue;
    seenVendorResumeIds.add(mapping.vendorResumeId);
    merged.push(mapping);
  }
  return merged;
}

export async function syncClaudeConnectedServiceHome(params: Readonly<{
  /** Names the folder the settings are made from: the user's own, for a group's home that of its active account. */
  sourceEnv: NodeJS.ProcessEnv;
  targetDir: string;
  /** The names in the environment of the process that the account itself brings. */
  accountEnvNames?: readonly string[];
  accountSettings?: AccountSettings | Readonly<Record<string, unknown>> | null;
  sessionDirectory?: string | null;
  preserveNativeAuthFiles?: boolean | undefined;
  sharingPolicyOverride?: ConnectedServicesProviderStateSharingPolicyV1 | null | undefined;
  vendorResumeId?: string | null | undefined;
  candidatePersistedSessionFile?: string | null | undefined;
  /** 'existing': the conversation is in the home already. Only the settings are prepared. */
  sessionStateMode?: 'existing' | undefined;
  destinationLockAlreadyHeld?: boolean | undefined;
}>): Promise<SyncClaudeConnectedServiceHomeResult> {
  const sync = async (): Promise<SyncClaudeConnectedServiceHomeResult> => {
    const settings = params.sharingPolicyOverride ?? resolveClaudeHomeSharingSettings(params.accountSettings ?? null);
    const sharesState = settings.stateMode === 'shared' && params.sessionStateMode !== 'existing';
    const sourceDir = resolveConfiguredClaudeConfigDir({ env: params.sourceEnv });
    await mkdir(params.targetDir, { recursive: true });

    const existingManifest = await readConnectedServiceStateSharingManifest(params.targetDir);
    const removeCredentialEntriesOptions = {
      preserveNativeAuthFiles: params.preserveNativeAuthFiles === true,
    };
    await removeClaudeCredentialEntries(params.targetDir, removeCredentialEntriesOptions);

    const sharedSourceProjectsRoot = join(sourceDir, 'projects');
    // Candidate import runs BEFORE the descriptor applies (import-then-link, F15/H4 ordering) and
    // through the conflict-reconciling importer so divergent copies converge on the canonical jsonl.
    const candidateSessionFileMappings = sharesState
      ? await importClaudeCandidatePersistedSessionFile({
          vendorResumeId: params.vendorResumeId ?? null,
          candidatePersistedSessionFile: params.candidatePersistedSessionFile ?? null,
          destinationProjectsRoot: sharedSourceProjectsRoot,
        })
      : [];
    const importSessionRoots = sharesState
        ? [
            {
              sourceRoot: join(params.targetDir, 'projects'),
              destinationRoot: sharedSourceProjectsRoot,
              includeFile: (relativePath: string) => relativePath.toLowerCase().endsWith('.jsonl'),
            },
          ]
        : [];
    const sanitizeSettings = (content: string) => sanitizeClaudeAccountSettingsJson(content, params.accountEnvNames);
    const copyTransformByEntry: Record<string, (content: string) => string> = {};
    for (const entryName of CLAUDE_SETTINGS_HOME_ENTRIES) {
      // The step below writes a file for each transform, also where the user has none.
      const exists = await stat(join(sourceDir, entryName)).then((st) => st.isFile()).catch(() => false);
      if (exists) copyTransformByEntry[entryName] = sanitizeSettings;
    }
    const applyResult = await applyConnectedServiceStateSharingDescriptor({
      descriptor: claudeConnectedServiceStateSharingDescriptor,
      sourceRoot: sourceDir,
      targetRoot: params.targetDir,
      configMode: settings.configMode,
      requestedStateMode: settings.stateMode,
      effectiveStateMode: settings.stateMode,
      existingManifest,
      copyTransformByEntry,
      ownConfigTransformByEntry: Object.fromEntries(
        CLAUDE_SETTINGS_HOME_ENTRIES.map((entryName) => [entryName, sanitizeSettings]),
      ),
      leaveState: params.sessionStateMode === 'existing',
      sessionImportRoots: importSessionRoots,
      resolveVendorResumeIdFromImportedFile: resolveVendorResumeIdFromImportedClaudeSession,
      providerLabel: 'Claude',
    });

    await removeClaudeCredentialEntries(params.targetDir, removeCredentialEntriesOptions);
    // No post-descriptor source→target session import is needed: in shared mode the descriptor has
    // already materialized `projects` from the shared store (symlink or hard-link fallback), and
    // its `block_continuity` degrade policy means a link failure throws instead of leaving a
    // degraded-shared home — so a source-store re-import would only re-walk the store onto itself.
    await materializeClaudeWorkspaceTrust({
      sourceEnv: params.sourceEnv,
      targetDir: params.targetDir,
      sessionDirectory: params.sessionDirectory ?? process.cwd(),
    });
    await writeConnectedServiceStateSharingManifest(params.targetDir, {
      ...applyResult.manifest,
      sessionFileMappings: await mergeClaudeSessionFileMappings({
        previousMappings: candidateSessionFileMappings,
        nextMappings: applyResult.manifest.sessionFileMappings,
      }),
    });

    return {
      providerId: 'claude',
      requestedStateMode: applyResult.manifest.requestedStateMode,
      effectiveStateMode: applyResult.manifest.effectiveStateMode,
      diagnostics: applyResult.diagnostics,
    };
  };
  if (params.destinationLockAlreadyHeld === true) {
    return await sync();
  }
  return await withConnectedServiceStateSharingDestinationLock(params.targetDir, sync, { providerId: 'claude' });
}
