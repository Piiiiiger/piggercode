import { lstat, mkdir, mkdtemp, open, readdir, readFile, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import { stringify, type TomlTable, type TomlValue } from 'smol-toml';

import {
  resolveConnectedServicesProviderStateSharingPolicyV1,
  type AccountSettings,
  type ConnectedServicesProviderStateSharingPolicyV1,
} from '@piggercode/protocol';

import { codexConnectedServiceStateSharingDescriptor } from '@/backends/codex/connectedServices/codexConnectedServiceStateSharingDescriptor';
import { resolveConfiguredCodexHome } from '@/backends/codex/utils/resolveConfiguredCodexHome';
import { isMatchingCodexRolloutFileName, normalizeCodexVendorResumeId } from '@/backends/codex/utils/codexSessionFiles';
import { CODEX_SESSION_MCP_SERVER_NAMES, withCodexSessionMcpServers } from '@/backends/codex/utils/codexSessionMcpServers';
import { isConnectedServiceAccountHome } from '@/daemon/connectedServices/homes/isConnectedServiceAccountHome';
import type { ConnectedServicesMaterializationDiagnostic } from '@/daemon/connectedServices/materialize/providerMaterializerTypes';
import { withConnectedServiceStateSharingLocks } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingLock';
import {
  readConnectedServiceStateSharingManifest,
  removeLegacyConnectedServiceStateSharingManifest,
  writeConnectedServiceStateSharingManifest,
} from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';
import { applyConnectedServiceStateSharingDescriptor, parseConnectedServiceTomlConfig } from '@/daemon/connectedServices/stateSharing/applyConnectedServiceStateSharingDescriptor';
import {
  importConnectedServiceSessionFiles,
  type ConnectedServiceSessionFileImportDetail,
} from '@/daemon/connectedServices/stateSharing/importConnectedServiceSessionFiles';
import { logger } from '@/ui/logger';

import { resolveConfiguredCodexSqliteHome } from './codexStateFileNames';
import { isCodexFixedJsonlStateFile, reconcileCodexSharedJsonlState } from './reconcileCodexSharedJsonlState';

const CODEX_IMPORTABLE_SESSION_HOME_ENTRIES = Object.freeze([
  'sessions',
  'archived_sessions',
] as const);

const CODEX_SHARED_STATE_DIRECTORY_ENTRIES = Object.freeze([
  'sessions',
  'archived_sessions',
  'thread-writer-locks',
  'memories',
] as const);

const CODEX_SHARED_STATE_FILE_ENTRIES = Object.freeze([
  'session_index.jsonl',
  'history.jsonl',
] as const);

type CodexStateMode = 'shared' | 'isolated';

// Codex keys local hook decisions by the defining file; plugin keys use stable plugin IDs.
const CODEX_HOOK_CONFIG_ENTRIES = ['hooks.json', 'config.toml'] as const;

export type SyncCodexConnectedServiceHomeResult = Readonly<{
  providerId: 'codex';
  requestedStateMode: CodexStateMode;
  effectiveStateMode: CodexStateMode;
  diagnostics: readonly ConnectedServicesMaterializationDiagnostic[];
  targetSqliteHome: string;
}>;

function resolveCodexHomeSharingSettings(
  settingsLike: AccountSettings | Readonly<Record<string, unknown>> | null | undefined,
): ConnectedServicesProviderStateSharingPolicyV1 {
  return resolveConnectedServicesProviderStateSharingPolicyV1(
    settingsLike?.connectedServicesProviderStateSharingSettingsV1,
    'codex',
  );
}

function dedupeEntries(entries: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of entries) {
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function asTomlTable(value: TomlValue | undefined): TomlTable | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as TomlTable : null;
}

async function readCodexProfileHookState(effectiveCodexHome: string): Promise<TomlTable> {
  const configPath = join(effectiveCodexHome, 'config.toml');
  try {
    // Only preferences owned by this profile may survive replacement. A linked
    // native config does not establish a profile-owned hook trust decision.
    if (!(await lstat(configPath)).isFile()) return {};
    const content = await readFile(configPath, 'utf8');
    let config: TomlTable;
    try {
      config = parseConnectedServiceTomlConfig(content, configPath);
    } catch (error) {
      logger.infoFile('[Codex] Rebuilding malformed profile config from native config or defaults', error);
      return {};
    }
    const states = asTomlTable(asTomlTable(config.hooks)?.state);
    const ownState: TomlTable = {};
    for (const [key, value] of Object.entries(states ?? {})) {
      if (!CODEX_HOOK_CONFIG_ENTRIES.some((entry) => key.startsWith(`${join(effectiveCodexHome, entry)}:`))) continue;
      const state = asTomlTable(value);
      if (!state) continue;
      const fields: TomlTable = {};
      if (typeof state.trusted_hash === 'string') fields.trusted_hash = state.trusted_hash;
      if (typeof state.enabled === 'boolean') fields.enabled = state.enabled;
      if (Object.keys(fields).length > 0) ownState[key] = fields;
    }
    return ownState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return {};
    throw error;
  }
}

/** Settings that send Codex's requests, and the login in them, to another provider or address (Codex 0.180.0). */
const CODEX_LOGIN_ROUTE_SETTINGS = [
  'model_provider',
  'openai_base_url',
  'chatgpt_base_url',
  'experimental_realtime_ws_base_url',
  'experimental_realtime_webrtc_call_base_url',
] as const;

/** An account's login goes only to OpenAI, whatever the user's own Codex is set to, in general or by its profile. */
function dropCodexLoginRoutes(config: TomlTable): boolean {
  const activeProfile = typeof config.profile === 'string'
    ? asTomlTable(asTomlTable(config.profiles)?.[config.profile.trim()])
    : null;
  let dropped = false;
  for (const settings of [config, activeProfile]) {
    for (const key of CODEX_LOGIN_ROUTE_SETTINGS) {
      if (!settings || !(key in settings)) continue;
      delete settings[key];
      dropped = true;
    }
  }
  return dropped;
}

function mergeCodexHookState(content: string, ownState: TomlTable, sourceHome: string, effectiveHome: string): string {
  if (!content.trim() && Object.keys(ownState).length === 0) return '';
  const config = parseConnectedServiceTomlConfig(content, join(sourceHome, 'config.toml'));
  let changed = dropCodexLoginRoutes(config);
  const hooks = asTomlTable(config.hooks);
  const sourceState = asTomlTable(hooks?.state);
  if (sourceState || Object.keys(ownState).length > 0) {
    const rebasedState = Object.fromEntries(Object.entries(sourceState ?? {}).map(([key, value]) => {
      for (const entry of CODEX_HOOK_CONFIG_ENTRIES) {
        const prefix = `${join(sourceHome, entry)}:`;
        if (key.startsWith(prefix)) return [`${join(effectiveHome, entry)}:${key.slice(prefix.length)}`, value];
      }
      return [key, value];
    }));
    config.hooks = { ...hooks, state: { ...rebasedState, ...ownState } };
    changed = true;
  }
  if (!changed) return content;
  // Retain native trust hashes verbatim. Codex remains the authority that
  // compares them with the current hook definition and marks changes untrusted.
  return stringify(config);
}

async function resolveCodexConfigEntryNames(sourceCodexHome: string): Promise<readonly string[]> {
  const names: string[] = [];
  for (const descriptorEntry of codexConnectedServiceStateSharingDescriptor.config.entries) {
    if (descriptorEntry.path !== 'skills') {
      names.push(descriptorEntry.path);
      continue;
    }
    const skillsPath = join(sourceCodexHome, 'skills');
    let childNames: string[];
    try {
      childNames = await readdir(skillsPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err?.code === 'ENOENT') continue;
      throw error;
    }
    for (const childName of childNames) {
      names.push(join('skills', childName));
    }
  }
  return dedupeEntries(names);
}

/** For a config the home keeps for itself: it stays as the user wrote it, except for where the login goes. */
function withoutCodexLoginRoutes(content: string, configPath: string): string {
  const config = parseConnectedServiceTomlConfig(content, configPath);
  return dropCodexLoginRoutes(config) ? stringify(config) : content;
}

/**
 * An account's settings are made from the user's own Codex, never from a folder PiggerCode keeps for an account:
 * that one holds a copy, or what an earlier version left there. The environment names one when the daemon was
 * started inside a session. Each of the two variables is judged by itself.
 */
async function resolveCodexSourceEnv(params: Readonly<{
  activeServerDir: string;
  processEnv: NodeJS.ProcessEnv;
}>): Promise<NodeJS.ProcessEnv> {
  const { activeServerDir } = params;
  const sourceEnv = { ...params.processEnv };
  if (await isConnectedServiceAccountHome({ activeServerDir, path: resolveConfiguredCodexHome(sourceEnv) })) {
    delete sourceEnv.CODEX_HOME;
  }
  if (await isConnectedServiceAccountHome({ activeServerDir, path: resolveConfiguredCodexSqliteHome(sourceEnv) })) {
    delete sourceEnv.CODEX_SQLITE_HOME;
  }
  return sourceEnv;
}

function resolveVendorResumeIdFromImportedRollout(
  detail: ConnectedServiceSessionFileImportDetail,
): string | null {
  const candidates = [basename(detail.sourcePath), basename(detail.destinationPath), detail.relativePath];
  for (const candidate of candidates) {
    const match = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(candidate);
    if (match) return match[1];
  }
  return null;
}

async function ensureNativeCodexSharedStateStore(sourceCodexHome: string): Promise<void> {
  await mkdir(sourceCodexHome, { recursive: true });
  await Promise.all(CODEX_SHARED_STATE_DIRECTORY_ENTRIES.map(async (entryName) => {
    await mkdir(join(sourceCodexHome, entryName), { recursive: true });
  }));
  await Promise.all(CODEX_SHARED_STATE_FILE_ENTRIES.map(async (entryName) => {
    const handle = await open(join(sourceCodexHome, entryName), 'a');
    await handle.close();
  }));
}

async function backfillCodexNonSessionState(params: Readonly<{
  destinationCodexHome: string;
  previousCodexHome?: string | null;
  sourceCodexHome: string;
}>): Promise<void> {
  for (const stateSourceHome of dedupeEntries([
    resolve(params.destinationCodexHome),
    ...(params.previousCodexHome ? [resolve(params.previousCodexHome)] : []),
  ])) {
    await importConnectedServiceSessionFiles({
      roots: [{
        sourceRoot: stateSourceHome,
        destinationRoot: params.sourceCodexHome,
        includeDirectory: (relativePath) =>
          relativePath === 'memories' || relativePath.startsWith('memories/'),
        includeFile: (relativePath) =>
          relativePath.startsWith('memories/'),
      }],
    });
    await reconcileCodexSharedJsonlState({
      previousCodexHome: stateSourceHome,
      sourceCodexHome: params.sourceCodexHome,
    });
  }
}

async function withCodexSharedStatePreflightSource<T>(params: Readonly<{
  enabled: boolean;
  sourceCodexHome: string;
  run: (preflightSourceCodexHome: string | null) => Promise<T>;
}>): Promise<T> {
  if (!params.enabled) return await params.run(null);
  await mkdir(params.sourceCodexHome, { recursive: true });
  // Shared preparation holds the source-home lock for this whole callback. A prior invocation
  // cannot still own a scratch directory here, so remove interrupted preflights before ours exists.
  for (const entry of await readdir(params.sourceCodexHome, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name.startsWith('.happier-state-preflight-')) {
      await rm(join(params.sourceCodexHome, entry.name), { recursive: true, force: true });
    }
  }
  const preflightSourceCodexHome = await mkdtemp(join(params.sourceCodexHome, '.happier-state-preflight-'));
  try {
    await Promise.all(CODEX_SHARED_STATE_DIRECTORY_ENTRIES.map(async (entryName) => {
      await mkdir(join(preflightSourceCodexHome, entryName), { recursive: true });
    }));
    await Promise.all(CODEX_SHARED_STATE_FILE_ENTRIES.map(async (entryName) => {
      const handle = await open(join(preflightSourceCodexHome, entryName), 'w');
      await handle.close();
    }));
    return await params.run(preflightSourceCodexHome);
  } finally {
    await rm(preflightSourceCodexHome, { recursive: true, force: true });
  }
}

export async function syncCodexConnectedServiceHome(params: Readonly<{
  destinationCodexHome: string;
  previousCodexHome?: string | null;
  activeServerDir: string;
  vendorResumeId?: string | null;
  accountSettings?: AccountSettings | Readonly<Record<string, unknown>> | null;
  processEnv?: NodeJS.ProcessEnv;
  /** 'existing': the conversation is in the home already. Only the settings are prepared. */
  sessionStateMode?: 'existing';
}>): Promise<SyncCodexConnectedServiceHomeResult> {
  const settings = resolveCodexHomeSharingSettings(params.accountSettings ?? null);
  const leaveState = params.sessionStateMode === 'existing';
  const sharesState = settings.stateMode === 'shared' && !leaveState;
  const sourceEnv = await resolveCodexSourceEnv({
    activeServerDir: params.activeServerDir,
    processEnv: params.processEnv ?? process.env,
  });
  const sourceCodexHome = resolve(resolveConfiguredCodexHome(sourceEnv));
  const lockRoots = sharesState
    ? [params.destinationCodexHome, sourceCodexHome]
    : [params.destinationCodexHome];
  return await withConnectedServiceStateSharingLocks(lockRoots, async () => {
    await mkdir(params.destinationCodexHome, { recursive: true });
    const manifest = await readConnectedServiceStateSharingManifest(params.destinationCodexHome);
    const hookState = settings.configMode === 'isolated'
      ? {}
      : await readCodexProfileHookState(params.destinationCodexHome);
    const configEntryNames = await resolveCodexConfigEntryNames(sourceCodexHome);

    const applyResult = await withCodexSharedStatePreflightSource({
      enabled: sharesState,
      sourceCodexHome,
      run: async (preflightSourceCodexHome) => await applyConnectedServiceStateSharingDescriptor({
        descriptor: codexConnectedServiceStateSharingDescriptor,
        sourceRoot: sourceCodexHome,
        targetRoot: params.destinationCodexHome,
        configMode: settings.configMode,
        requestedStateMode: settings.stateMode,
        effectiveStateMode: settings.stateMode,
        existingManifest: manifest,
        configEntryNames,
        copyTransformByEntry: {
          'config.toml': (content) => withCodexSessionMcpServers(
            mergeCodexHookState(content, hookState, sourceCodexHome, resolve(params.destinationCodexHome)),
            CODEX_SESSION_MCP_SERVER_NAMES,
          ),
        },
        ownConfigTransformByEntry: {
          'config.toml': (content) => withoutCodexLoginRoutes(content, join(params.destinationCodexHome, 'config.toml')),
        },
        leaveState,
        prepareSharedStateSource: preflightSourceCodexHome ? async () => {
          await backfillCodexNonSessionState({
            destinationCodexHome: params.destinationCodexHome,
            previousCodexHome: params.previousCodexHome ?? null,
            sourceCodexHome,
          });
          await ensureNativeCodexSharedStateStore(sourceCodexHome);
        } : undefined,
        statePreflightSourceRoot: preflightSourceCodexHome ?? undefined,
        sessionImportRoots: sharesState
          ? dedupeEntries([
            resolve(params.destinationCodexHome),
            ...(params.previousCodexHome ? [resolve(params.previousCodexHome)] : []),
          ]).flatMap((sessionSourceHome) => CODEX_IMPORTABLE_SESSION_HOME_ENTRIES.map((entryName) => ({
            sourceRoot: join(sessionSourceHome, entryName),
            destinationRoot: join(sourceCodexHome, entryName),
            includeFile: (relativePath: string) => relativePath.toLowerCase().endsWith('.jsonl'),
          })))
          : [],
        resolveVendorResumeIdFromImportedFile: resolveVendorResumeIdFromImportedRollout,
        providerLabel: 'Codex',
      }),
    });

    if (settings.stateMode === 'isolated' && !leaveState && params.previousCodexHome
      && resolve(params.previousCodexHome) !== resolve(params.destinationCodexHome)) {
      if (await isConnectedServiceAccountHome({
        activeServerDir: params.activeServerDir,
        path: params.previousCodexHome,
      })) {
        const vendorResumeId = normalizeCodexVendorResumeId(params.vendorResumeId);
        if (vendorResumeId) {
          // Account-local history is not session carry-forward. Adopt only the requested
          // conversation through the same importer; archives, memories and fixed indexes stay local.
          await importConnectedServiceSessionFiles({ roots: [{
            sourceRoot: join(params.previousCodexHome, 'sessions'),
            destinationRoot: join(params.destinationCodexHome, 'sessions'),
            includeFile: path => isMatchingCodexRolloutFileName(basename(path), vendorResumeId),
          }] });
        }
      } else {
        const { entries } = codexConnectedServiceStateSharingDescriptor.state;
        // Legacy per-session homes belong to this resumed session, not another account. Canonical
        // preparation detaches borrowed state first; symlinked ambient state is never bulk-imported.
        await importConnectedServiceSessionFiles({ roots: [{
          sourceRoot: params.previousCodexHome, destinationRoot: params.destinationCodexHome,
          includeDirectory: (path) => entries.some((entry) => path === entry || path.startsWith(`${entry}/`) || entry.startsWith(`${path}/`)),
          includeFile: (path) => !isCodexFixedJsonlStateFile(path)
            && entries.some((entry) => path === entry || path.startsWith(`${entry}/`)),
        }] });
        await reconcileCodexSharedJsonlState({
          previousCodexHome: params.previousCodexHome,
          sourceCodexHome: params.destinationCodexHome,
          localStateOnly: true,
        });
      }
    }
    const configComesFromSource = applyResult.manifest.configEntries.includes('config.toml');
    await writeConnectedServiceStateSharingManifest(params.destinationCodexHome, {
      ...applyResult.manifest,
      ...(configComesFromSource ? { configSourceHome: sourceCodexHome } : {}),
    });
    await removeLegacyConnectedServiceStateSharingManifest(params.destinationCodexHome);

    return {
      providerId: 'codex',
      requestedStateMode: applyResult.manifest.requestedStateMode,
      effectiveStateMode: applyResult.manifest.effectiveStateMode,
      diagnostics: applyResult.diagnostics,
      targetSqliteHome: applyResult.manifest.effectiveStateMode === 'shared'
        ? resolve(resolveConfiguredCodexSqliteHome(sourceEnv))
        : params.destinationCodexHome,
    };
  }, { providerId: 'codex' });
}
