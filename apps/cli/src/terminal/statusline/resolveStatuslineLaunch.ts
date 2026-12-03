import { randomUUID } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import {
  CLI_STATUSLINE_LAUNCHER_FILENAME,
  ensureInstalledCliStatuslineLauncherSync,
  resolveFirstPartyInstallLayout,
  resolveInstalledFirstPartyComponentPaths,
} from '@piggercode/cli-common/firstPartyRuntime';
import { expandHomeDirPath, resolveHappyHomeDirFromEnvironment } from '@piggercode/cli-common/providers';
import type { PublicReleaseRingId } from '@piggercode/release-runtime/releaseRings';
import { parse as parseToml, stringify as stringifyToml, type TomlTable, type TomlValue } from 'smol-toml';

import { resolveNodeBackedMcpServerCommand } from '@/mcp/runtime/resolveNodeBackedMcpServerCommand';
import { projectPath } from '@/projectPath';
import { resolveExistingManagedNodeBinaryPath } from '@/runtime/js/managedJavaScriptRuntime';
import { requireJavaScriptRuntimeExecutable } from '@/runtime/js/requireJavaScriptRuntimeExecutable';
import { logger } from '@/ui/logger';
import { isBun } from '@/utils/runtime';

import type { StatuslineProviderKind } from './transcriptSpend';

export type StatuslineProcessSpec = Readonly<{
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
}>;

export const CODEX_STATUSLINE_MCP_SERVER_NAME = 'piggercode_statusline';

const ALL_RELEASE_RINGS: readonly PublicReleaseRingId[] = ['stable', 'preview', 'publicdev'];
const STATUSLINE_DIST_RELATIVE_SUFFIX = 'package-dist/terminal/statusline/cliStatuslineEntrypoint.mjs';

function quotePosixArg(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function quoteCmdArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function formatStatuslineShellCommand(
  spec: StatuslineProcessSpec,
  platform: NodeJS.Platform = process.platform,
): string {
  const allArgs = [spec.command, ...spec.args];
  if (platform === 'win32') {
    const envAssigns = Object.entries(spec.env ?? {}).map(([k, v]) => `set "${k}=${v.replace(/"/g, '""')}" && `);
    return `${envAssigns.join('')}${allArgs.map(quoteCmdArg).join(' ')}`;
  }
  const envPrefix = Object.entries(spec.env ?? {}).map(([k, v]) => `${k}=${quotePosixArg(v)} `).join('');
  return `${envPrefix}${allArgs.map(quotePosixArg).join(' ')}`;
}

function normalizeComparablePath(pathLike: string, platform: NodeJS.Platform = process.platform): string {
  let normalized = String(pathLike ?? '').trim().replace(/^\\\\\?\\/, '').replaceAll('\\', '/');
  if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function tryRealpath(pathLike: string): string | null {
  try {
    return realpathSync(pathLike);
  } catch {
    return null;
  }
}

function collectCandidatePathForms(pathLike: string, platform: NodeJS.Platform = process.platform): string[] {
  const forms = new Set<string>();
  const norm = normalizeComparablePath(pathLike, platform);
  if (norm) forms.add(norm);
  const real = tryRealpath(pathLike);
  if (real) {
    const normReal = normalizeComparablePath(real, platform);
    if (normReal) forms.add(normReal);
  }
  return [...forms];
}

function isPathInsideOrEqual(candidate: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  const cForms = collectCandidatePathForms(candidate, platform);
  const rForms = collectCandidatePathForms(root, platform);
  for (const c of cForms) {
    for (const r of rForms) {
      if (c === r || c.startsWith(`${r}/`)) return true;
    }
  }
  return false;
}

function unwrapManagedJsRuntimeExecutable(runtimeCommand: string, platform: NodeJS.Platform = process.platform): string {
  const base = basename(runtimeCommand.replaceAll('\\', '/')).toLowerCase();
  if (base === 'happier-js-runtime' || base === 'happier-js-runtime.cmd') {
    const candidate = platform === 'win32'
      ? join(dirname(runtimeCommand), '..', 'runtime', 'node.exe')
      : join(dirname(runtimeCommand), '..', 'runtime', 'bin', 'node');
    try {
      accessSync(candidate, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
      return candidate;
    } catch {
      return runtimeCommand;
    }
  }
  return runtimeCommand;
}

function detectRunningManagedCliChannel(params: Readonly<{
  processEnv: NodeJS.ProcessEnv;
  currentExecPath: string;
  argv: readonly string[];
  moduleRoot: string;
  platform: NodeJS.Platform;
}>): PublicReleaseRingId | null {
  const probes = [
    params.currentExecPath,
    params.argv[0] ?? '',
    params.argv[1] ?? '',
    params.moduleRoot,
  ].filter((item) => typeof item === 'string' && item.trim().length > 0);

  for (const channel of ALL_RELEASE_RINGS) {
    const layout = resolveFirstPartyInstallLayout({
      componentId: 'happier-cli',
      channel,
      processEnv: params.processEnv,
    });
    const shimCandidates = layout.installShims.flatMap((name) => [
      join(layout.shimDir, name),
      join(layout.shimDir, `${name}.exe`),
    ]);

    for (const probe of probes) {
      if (isPathInsideOrEqual(probe, layout.installRoot, params.platform)) {
        return channel;
      }
      for (const shim of shimCandidates) {
        const probeForms = collectCandidatePathForms(probe, params.platform);
        const shimForms = collectCandidatePathForms(shim, params.platform);
        if (probeForms.some((p) => shimForms.includes(p))) {
          return channel;
        }
      }
    }
  }

  return null;
}

function resolveManagedChannelStableStatuslineTargetSync(params: Readonly<{
  channel: PublicReleaseRingId;
  processEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  fallbackRuntimeCommand?: string | null;
}>): Readonly<{ nodeCommand: string; launcherPath: string }> | null {
  const paths = resolveInstalledFirstPartyComponentPaths({
    componentId: 'happier-cli',
    channel: params.channel,
    processEnv: params.processEnv,
  });
  const activePayloadRoot = paths.resolvedCurrentPath ?? paths.currentPath;
  const activeEntrypoint = join(
    activePayloadRoot,
    'package-dist',
    'terminal',
    'statusline',
    'cliStatuslineEntrypoint.mjs',
  );
  if (!existsSync(activeEntrypoint)) {
    return null;
  }

  const launcherPath = ensureInstalledCliStatuslineLauncherSync({
    channel: params.channel,
    processEnv: params.processEnv,
  });
  if (!launcherPath || !existsSync(launcherPath)) {
    return null;
  }

  const rawNode = resolveExistingManagedNodeBinaryPath(params.processEnv)
    ?? (params.fallbackRuntimeCommand ? unwrapManagedJsRuntimeExecutable(params.fallbackRuntimeCommand, params.platform) : null);
  if (!rawNode) {
    return null;
  }

  return {
    nodeCommand: rawNode,
    launcherPath,
  };
}

export async function resolveCliStatuslineProcessSpec(
  provider: StatuslineProviderKind,
  options?: Readonly<{
    processEnv?: NodeJS.ProcessEnv;
    currentExecPath?: string;
    argv?: readonly string[];
    moduleRoot?: string;
    platform?: NodeJS.Platform;
  }>,
): Promise<StatuslineProcessSpec | null> {
  const processEnv = options?.processEnv ?? process.env;
  const currentExecPath = options?.currentExecPath ?? process.execPath;
  const argv = options?.argv ?? process.argv;
  const moduleRoot = options?.moduleRoot ?? projectPath();
  const platform = options?.platform ?? process.platform;

  try {
    const managedChannel = detectRunningManagedCliChannel({
      processEnv,
      currentExecPath,
      argv,
      moduleRoot,
      platform,
    });

    if (managedChannel) {
      let fallbackRuntime: string | null = resolveExistingManagedNodeBinaryPath(processEnv);
      if (!fallbackRuntime) {
        fallbackRuntime = await requireJavaScriptRuntimeExecutable({
          isBunRuntime: isBun(),
          targetLabel: 'built-in statusline',
          processEnv,
          currentExecPath,
        }).catch(() => null);
      }
      const stableTarget = resolveManagedChannelStableStatuslineTargetSync({
        channel: managedChannel,
        processEnv,
        platform,
        fallbackRuntimeCommand: fallbackRuntime,
      });
      if (stableTarget) {
        return {
          command: stableTarget.nodeCommand,
          args: ['--no-warnings', '--no-deprecation', stableTarget.launcherPath, provider],
        };
      }
    }

    const resolved = await resolveNodeBackedMcpServerCommand({
      distEntrypointSegments: ['terminal', 'statusline', 'cliStatuslineEntrypoint.mjs'],
      sourceEntrypointSegments: ['terminal', 'statusline', 'cliStatuslineEntrypoint.ts'],
      args: [provider],
    });
    return {
      command: resolved.command,
      args: resolved.args,
      ...(resolved.env ? { env: resolved.env } : {}),
    };
  } catch (error) {
    logger.debug('[statusline] Could not resolve built-in statusline entrypoint', error);
    return null;
  }
}

export async function resolveCliStatuslineShellCommand(
  provider: 'claude' | 'agy',
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const spec = await resolveCliStatuslineProcessSpec(provider, { platform });
  return spec ? formatStatuslineShellCommand(spec, platform) : null;
}

export function buildCodexStatuslineOverrideArgs(spec: StatuslineProcessSpec): string[] {
  const args = [
    '-c',
    'features.tui_extensions_statusline=true',
    '-c',
    `mcp_servers.${CODEX_STATUSLINE_MCP_SERVER_NAME}.command=${JSON.stringify(spec.command)}`,
    '-c',
    `mcp_servers.${CODEX_STATUSLINE_MCP_SERVER_NAME}.args=${JSON.stringify([...spec.args])}`,
  ];
  if (spec.env && Object.keys(spec.env).length > 0) {
    for (const [k, v] of Object.entries(spec.env)) {
      args.push('-c', `mcp_servers.${CODEX_STATUSLINE_MCP_SERVER_NAME}.env.${k}=${JSON.stringify(v)}`);
    }
  }
  args.push('-c', `tui.status_line_provider={server="${CODEX_STATUSLINE_MCP_SERVER_NAME}",tool="statusline"}`);
  return args;
}

function matchesStatuslineServerEntry(existing: unknown, spec: StatuslineProcessSpec): boolean {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false;
  const rec = existing as Record<string, unknown>;
  if (rec.command !== spec.command) return false;
  if (!Array.isArray(rec.args) || rec.args.length !== spec.args.length) return false;
  for (let i = 0; i < spec.args.length; i += 1) {
    if (rec.args[i] !== spec.args[i]) return false;
  }
  const desiredEnvKeys = Object.keys(spec.env ?? {});
  const existingEnv = rec.env;
  if (desiredEnvKeys.length === 0) {
    return existingEnv === undefined;
  }
  if (!existingEnv || typeof existingEnv !== 'object' || Array.isArray(existingEnv)) return false;
  const envRec = existingEnv as Record<string, unknown>;
  if (Object.keys(envRec).length !== desiredEnvKeys.length) return false;
  return desiredEnvKeys.every((k) => envRec[k] === spec.env?.[k]);
}

function matchesStatuslineProviderEntry(existing: unknown): boolean {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false;
  const rec = existing as Record<string, unknown>;
  return rec.server === CODEX_STATUSLINE_MCP_SERVER_NAME && rec.tool === 'statusline';
}

function asTomlTable(value: TomlValue | undefined): TomlTable {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as TomlTable) } : {};
}

function resolveSymlinkSafeWriteTarget(filePath: string): Readonly<{ targetPath: string; existingMode?: number }> {
  try {
    const lstat = lstatSync(filePath);
    const targetPath = lstat.isSymbolicLink() ? realpathSync(filePath) : filePath;
    const targetStat = statSync(targetPath);
    return { targetPath, existingMode: targetStat.mode & 0o777 };
  } catch {
    return { targetPath: filePath };
  }
}

function writeFileAtomicPreservingSymlink(filePath: string, content: string, fallbackMode?: number): boolean {
  const { targetPath, existingMode } = resolveSymlinkSafeWriteTarget(filePath);
  const mode = existingMode ?? fallbackMode;
  try {
    mkdirSync(dirname(targetPath), { recursive: true });
    const tmp = `${targetPath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
    try {
      writeFileSync(tmp, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
      renameSync(tmp, targetPath);
      return true;
    } catch {
      rmSync(tmp, { force: true });
      return false;
    }
  } catch {
    return false;
  }
}

export function ensureCodexStatuslineConfigToml(codexHome: string, spec: StatuslineProcessSpec): boolean {
  const configPath = join(codexHome, 'config.toml');
  let raw = '';
  try {
    raw = readFileSync(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      return false;
    }
  }

  let parsed: TomlTable = {};
  if (raw.trim()) {
    try {
      parsed = parseToml(raw) as TomlTable;
    } catch (error) {
      logger.debug('[statusline] Leaving malformed Codex config.toml untouched', error);
      return false;
    }
  }

  const features = asTomlTable(parsed.features);
  const mcpServers = asTomlTable(parsed.mcp_servers);
  const tui = asTomlTable(parsed.tui);
  const serverEntry: TomlTable = {
    command: spec.command,
    args: [...spec.args],
  };
  if (spec.env && Object.keys(spec.env).length > 0) {
    serverEntry.env = { ...spec.env };
  }
  const providerEntry: TomlTable = {
    server: CODEX_STATUSLINE_MCP_SERVER_NAME,
    tool: 'statusline',
  };
  if (
    features.tui_extensions_statusline === true
    && matchesStatuslineServerEntry(mcpServers[CODEX_STATUSLINE_MCP_SERVER_NAME], spec)
    && matchesStatuslineProviderEntry(tui.status_line_provider)
  ) {
    return false;
  }

  features.tui_extensions_statusline = true;
  parsed.features = features;
  mcpServers[CODEX_STATUSLINE_MCP_SERVER_NAME] = serverEntry;
  parsed.mcp_servers = mcpServers;
  tui.status_line_provider = providerEntry;
  parsed.tui = tui;

  const serialized = `${stringifyToml(parsed).trimEnd()}\n`;
  if (serialized === raw) return false;
  return writeFileAtomicPreservingSymlink(configPath, serialized);
}

function updateJsonSettingsFile(
  filePath: string,
  mutate: (current: Record<string, unknown>) => Record<string, unknown>,
  mode?: number,
): boolean {
  let raw = '';
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return false;
  }

  let parsed: Record<string, unknown> = {};
  if (raw.trim()) {
    try {
      const candidate = JSON.parse(raw) as unknown;
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
      parsed = { ...(candidate as Record<string, unknown>) };
    } catch {
      return false;
    }
  }

  const next = mutate(parsed);
  const indentMatch = raw.match(/^\{\r?\n([ \t]+)"/);
  const indent = indentMatch?.[1] ?? 2;
  const serialized = `${JSON.stringify(next, null, indent)}\n`;
  if (serialized === raw) return false;
  return writeFileAtomicPreservingSymlink(filePath, serialized, mode);
}

export type InstalledStatuslinesReport = Readonly<{
  claudeSettingsPath: string;
  claudeUpdated: boolean;
  agySettingsPath: string;
  agyUpdated: boolean;
  codexConfigPath: string;
  codexUpdated: boolean;
}>;

export function installStatuslineIntoLocalConfigs(params: Readonly<{
  claudeSpec: StatuslineProcessSpec;
  agySpec: StatuslineProcessSpec;
  codexSpec: StatuslineProcessSpec;
  homeDir?: string;
  claudeConfigDir?: string;
  codexHome?: string;
  platform?: NodeJS.Platform;
}>): InstalledStatuslinesReport {
  const home = params.homeDir ?? homedir();
  const platform = params.platform ?? process.platform;
  const claudeConfigDir = params.claudeConfigDir ?? join(home, '.claude');
  const codexHome = params.codexHome ?? join(home, '.codex');
  const claudeSettingsPath = join(claudeConfigDir, 'settings.json');
  const agySettingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json');
  const codexConfigPath = join(codexHome, 'config.toml');

  const claudeCmd = formatStatuslineShellCommand(params.claudeSpec, platform);
  const agyCmd = formatStatuslineShellCommand(params.agySpec, platform);

  const claudeUpdated = updateJsonSettingsFile(claudeSettingsPath, (current) => {
    const prevStatusLine =
      current.statusLine && typeof current.statusLine === 'object' && !Array.isArray(current.statusLine)
        ? (current.statusLine as Record<string, unknown>)
        : {};
    const padding =
      typeof prevStatusLine.padding === 'number' && Number.isFinite(prevStatusLine.padding)
        ? prevStatusLine.padding
        : 0;
    const refreshInterval =
      typeof prevStatusLine.refreshInterval === 'number' && Number.isFinite(prevStatusLine.refreshInterval)
        ? prevStatusLine.refreshInterval
        : 15;
    const next: Record<string, unknown> = {
      ...current,
      statusLine: {
        ...prevStatusLine,
        type: 'command',
        command: claudeCmd,
        padding,
        refreshInterval,
      },
    };
    // Disable legacy standalone ccbar statusLine plugin if present so its SessionStart
    // repair hook does not overwrite statusLine back on next launch.
    if (current.enabledPlugins && typeof current.enabledPlugins === 'object' && !Array.isArray(current.enabledPlugins)) {
      const plugins = { ...(current.enabledPlugins as Record<string, unknown>) };
      let pluginsChanged = false;
      for (const key of Object.keys(plugins)) {
        if ((key === 'ccbar' || key.startsWith('ccbar@')) && plugins[key] === true) {
          plugins[key] = false;
          pluginsChanged = true;
        }
      }
      if (pluginsChanged) {
        next.enabledPlugins = plugins;
      }
    }
    return next;
  });

  const agyUpdated = updateJsonSettingsFile(
    agySettingsPath,
    (current) => {
      const prevStatusLine =
        current.statusLine && typeof current.statusLine === 'object' && !Array.isArray(current.statusLine)
          ? (current.statusLine as Record<string, unknown>)
          : {};
      const stackWithDefault =
        typeof prevStatusLine.stack_with_default === 'boolean' ? prevStatusLine.stack_with_default : false;
      return {
        ...current,
        statusLine: {
          ...prevStatusLine,
          type: 'command',
          command: agyCmd,
          stack_with_default: stackWithDefault,
        },
      };
    },
    0o600,
  );

  const codexUpdated = ensureCodexStatuslineConfigToml(codexHome, params.codexSpec);

  return {
    claudeSettingsPath,
    claudeUpdated,
    agySettingsPath,
    agyUpdated,
    codexConfigPath,
    codexUpdated,
  };
}

// ---------------------------------------------------------------------------
// Canonical Managed Statusline Ownership Matching & Self-Healing Migration
// ---------------------------------------------------------------------------

type MatchedManagedStatuslineInvocation = Readonly<{
  channel: PublicReleaseRingId;
  versionId: string | null;
  provider: StatuslineProviderKind;
  runtimeToken: string;
}>;

function isSafeVersionIdSegment(value: string): boolean {
  return (
    value.length > 0
    && value !== '.'
    && value !== '..'
    && !value.includes('/')
    && !value.includes('\\')
    && !value.includes('\0')
  );
}

function isRecognizedStatuslineJsRuntimeToken(token: string): boolean {
  const base = basename(token.trim().replaceAll('\\', '/')).toLowerCase();
  return (
    base === 'node'
    || base === 'node.exe'
    || base === 'happier-js-runtime'
    || base === 'happier-js-runtime.cmd'
  );
}

/**
 * Parses a simple shell command emitted by `formatStatuslineShellCommand` into
 * exact argv tokens. Rejects pipelines, compound commands, redirects, command
 * substitutions, env assignments, and unclosed quotes so user-composed wrappers
 * are never misidentified as PiggerCode-owned entries.
 */
function parseSimpleQuotedShellArgv(command: string, platform: NodeJS.Platform): string[] | null {
  if (!command) return null;

  const tokens: string[] = [];
  let i = 0;
  while (i < command.length) {
    while (i < command.length && (command[i] === ' ' || command[i] === '\t')) i += 1;
    if (i >= command.length) break;

    let token = '';
    let progressed = false;
    while (i < command.length && command[i] !== ' ' && command[i] !== '\t') {
      const c = command[i]!;
      if (c === '|' || c === '&' || c === ';' || c === '<' || c === '>' || c === '`' || c === '\n' || c === '\r') {
        return null;
      }
      if (c === "'") {
        i += 1;
        while (i < command.length && command[i] !== "'") {
          token += command[i]!;
          i += 1;
        }
        if (i >= command.length) return null;
        i += 1; // consume closing '
        progressed = true;
      } else if (c === '"') {
        i += 1;
        while (i < command.length) {
          if (command[i] === '"') {
            if (platform === 'win32' && command[i + 1] === '"') {
              token += '"';
              i += 2;
              continue;
            }
            break;
          }
          if (platform !== 'win32' && command[i] === '\\' && i + 1 < command.length) {
            const next = command[i + 1]!;
            if (next === '"' || next === '\\' || next === '$' || next === '`') {
              token += next;
              i += 2;
              continue;
            }
          }
          if (platform !== 'win32' && (command[i] === '$' || command[i] === '`')) {
            return null;
          }
          token += command[i]!;
          i += 1;
        }
        if (i >= command.length) return null;
        i += 1; // consume closing "
        progressed = true;
      } else {
        if (c === '$' || c === '=') return null;
        token += c;
        i += 1;
        progressed = true;
      }
    }
    if (!progressed) return null;
    tokens.push(token);
  }

  return tokens.length > 0 ? tokens : null;
}

function matchManagedEntrypointPath(params: Readonly<{
  entrypointPath: string;
  processEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}>): Readonly<{ channel: PublicReleaseRingId; versionId: string | null }> | null {
  const entryNorm = normalizeComparablePath(params.entrypointPath, params.platform);
  if (!entryNorm) return null;

  for (const channel of ALL_RELEASE_RINGS) {
    const layout = resolveFirstPartyInstallLayout({
      componentId: 'happier-cli',
      channel,
      processEnv: params.processEnv,
    });
    const rootForms = collectCandidatePathForms(layout.installRoot, params.platform);
    for (const rootForm of rootForms) {
      const launcherForm = `${rootForm}/${normalizeComparablePath(CLI_STATUSLINE_LAUNCHER_FILENAME, params.platform)}`;
      if (entryNorm === launcherForm) {
        return { channel, versionId: null };
      }

      const versionsPrefix = `${rootForm}/versions/`;
      const expectedSuffix = `/${normalizeComparablePath(STATUSLINE_DIST_RELATIVE_SUFFIX, params.platform)}`;
      if (entryNorm.startsWith(versionsPrefix) && entryNorm.endsWith(expectedSuffix)) {
        const middle = entryNorm.slice(versionsPrefix.length, entryNorm.length - expectedSuffix.length);
        // Recover original-case version segment from raw entrypointPath when win32 lowercased it.
        const rawNormalizedSlashes = params.entrypointPath.trim().replace(/^\\\\\?\\/, '').replaceAll('\\', '/');
        const rawSegment = rawNormalizedSlashes.slice(
          rawNormalizedSlashes.length - expectedSuffix.length - middle.length,
          rawNormalizedSlashes.length - expectedSuffix.length,
        );
        const versionId = isSafeVersionIdSegment(rawSegment) ? rawSegment : (isSafeVersionIdSegment(middle) ? middle : '');
        if (versionId) {
          return { channel, versionId };
        }
      }
    }
  }

  return null;
}

function matchManagedStatuslineArgv(params: Readonly<{
  runtimeToken: string;
  args: readonly string[];
  expectedProvider: StatuslineProviderKind;
  processEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}>): MatchedManagedStatuslineInvocation | null {
  if (!isRecognizedStatuslineJsRuntimeToken(params.runtimeToken)) {
    return null;
  }
  if (params.args.length < 2) {
    return null;
  }
  const providerToken = params.args.at(-1);
  const entrypointToken = params.args.at(-2);
  if (providerToken !== params.expectedProvider || typeof entrypointToken !== 'string') {
    return null;
  }
  const leadingFlags = params.args.slice(0, -2);
  for (const flag of leadingFlags) {
    if (flag !== '--no-warnings' && flag !== '--no-deprecation') {
      return null;
    }
  }

  const entryMatch = matchManagedEntrypointPath({
    entrypointPath: entrypointToken,
    processEnv: params.processEnv,
    platform: params.platform,
  });
  if (!entryMatch) {
    return null;
  }

  return {
    channel: entryMatch.channel,
    versionId: entryMatch.versionId,
    provider: params.expectedProvider,
    runtimeToken: params.runtimeToken,
  };
}

export function rewriteStaleManagedStatuslineShellCommand(
  command: string,
  params: Readonly<{
    expectedProvider: 'claude' | 'agy';
    processEnv?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  }>,
): string | null {
  const processEnv = params.processEnv ?? process.env;
  const platform = params.platform ?? process.platform;
  const tokens = parseSimpleQuotedShellArgv(command, platform);
  if (!tokens || tokens.length < 3) return null;

  const matched = matchManagedStatuslineArgv({
    runtimeToken: tokens[0]!,
    args: tokens.slice(1),
    expectedProvider: params.expectedProvider,
    processEnv,
    platform,
  });
  if (!matched) return null;

  const target = resolveManagedChannelStableStatuslineTargetSync({
    channel: matched.channel,
    processEnv,
    platform,
    fallbackRuntimeCommand: matched.runtimeToken,
  });
  if (!target) return null;

  const desired = formatStatuslineShellCommand(
    {
      command: target.nodeCommand,
      args: ['--no-warnings', '--no-deprecation', target.launcherPath, params.expectedProvider],
    },
    platform,
  );
  return desired === command ? null : desired;
}

function stripJsoncComments(source: string): string {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < source.length) {
    const ch = source[i]!;
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function extractManagedVersionIdFromJsonOrJsonc(
  raw: string,
  expectedProvider: 'claude' | 'agy',
  processEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Readonly<{ channel: PublicReleaseRingId; versionId: string }> | null {
  if (!raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    try {
      parsed = JSON.parse(stripJsoncComments(raw));
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const statusLine = (parsed as Record<string, unknown>).statusLine;
  if (!statusLine || typeof statusLine !== 'object' || Array.isArray(statusLine)) return null;
  const rec = statusLine as Record<string, unknown>;
  if (rec.type !== 'command' || typeof rec.command !== 'string') return null;

  const tokens = parseSimpleQuotedShellArgv(rec.command, platform);
  if (!tokens || tokens.length < 3) return null;
  const matched = matchManagedStatuslineArgv({
    runtimeToken: tokens[0]!,
    args: tokens.slice(1),
    expectedProvider,
    processEnv,
    platform,
  });
  if (!matched || !matched.versionId) return null;
  return { channel: matched.channel, versionId: matched.versionId };
}

function repairJsonOrJsoncStatuslineFile(params: Readonly<{
  filePath: string;
  expectedProvider: 'claude' | 'agy';
  processEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  fallbackMode?: number;
}>): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let raw = '';
    try {
      raw = readFileSync(params.filePath, 'utf8');
    } catch {
      return false;
    }
    if (!raw.trim()) return false;

    let strictJson: Record<string, unknown> | null = null;
    let jsoncParsed: Record<string, unknown> | null = null;
    try {
      const candidate = JSON.parse(raw) as unknown;
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        strictJson = candidate as Record<string, unknown>;
      }
    } catch {
      try {
        const candidate = JSON.parse(stripJsoncComments(raw)) as unknown;
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          jsoncParsed = candidate as Record<string, unknown>;
        }
      } catch {
        return false;
      }
    }

    const activeDoc = strictJson ?? jsoncParsed;
    if (!activeDoc) return false;
    const statusLine = activeDoc.statusLine;
    if (!statusLine || typeof statusLine !== 'object' || Array.isArray(statusLine)) return false;
    const statusRec = statusLine as Record<string, unknown>;
    if (statusRec.type !== 'command' || typeof statusRec.command !== 'string') return false;

    const oldCommand = statusRec.command;
    const rewritten = rewriteStaleManagedStatuslineShellCommand(oldCommand, {
      expectedProvider: params.expectedProvider,
      processEnv: params.processEnv,
      platform: params.platform,
    });
    if (!rewritten || rewritten === oldCommand) return false;

    let nextSerialized: string;
    if (strictJson) {
      const indentMatch = raw.match(/^\{\r?\n([ \t]+)"/);
      const indent = indentMatch?.[1] ?? 2;
      const trailingNewline = raw.endsWith('\n') ? '\n' : '';
      const nextObj: Record<string, unknown> = {
        ...strictJson,
        statusLine: {
          ...statusRec,
          command: rewritten,
        },
      };
      nextSerialized = `${JSON.stringify(nextObj, null, indent)}${trailingNewline}`;
    } else {
      const oldJsonLiteral = JSON.stringify(oldCommand);
      const newJsonLiteral = JSON.stringify(rewritten);
      const firstIdx = raw.indexOf(oldJsonLiteral);
      if (firstIdx < 0 || raw.indexOf(oldJsonLiteral, firstIdx + oldJsonLiteral.length) >= 0) {
        return false;
      }
      nextSerialized = `${raw.slice(0, firstIdx)}${newJsonLiteral}${raw.slice(firstIdx + oldJsonLiteral.length)}`;
      try {
        const verified = JSON.parse(stripJsoncComments(nextSerialized)) as unknown;
        const expectedObj: Record<string, unknown> = {
          ...activeDoc,
          statusLine: {
            ...statusRec,
            command: rewritten,
          },
        };
        if (!isDeepStrictEqual(verified, expectedObj)) {
          return false;
        }
      } catch {
        return false;
      }
    }

    // Re-read before atomic rename to guard concurrent modifications by the provider CLI.
    try {
      if (readFileSync(params.filePath, 'utf8') !== raw) {
        continue;
      }
    } catch {
      return false;
    }

    return writeFileAtomicPreservingSymlink(params.filePath, nextSerialized, params.fallbackMode);
  }
  return false;
}

function findTomlSectionRange(raw: string, sectionHeader: string): Readonly<{ start: number; end: number }> | null {
  const lines = raw.split('\n');
  let offset = 0;
  let sectionStart = -1;
  for (const line of lines) {
    const trimmed = line.replace(/#.*$/, '').trim();
    if (sectionStart < 0) {
      if (trimmed === sectionHeader) {
        sectionStart = offset;
      }
    } else if (/^\[.+\]$/.test(trimmed)) {
      return { start: sectionStart, end: offset };
    }
    offset += line.length + 1;
  }
  return sectionStart >= 0 ? { start: sectionStart, end: raw.length } : null;
}

function repairCodexStatuslineConfigTomlFile(params: Readonly<{
  configPath: string;
  processEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}>): boolean {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let raw = '';
    try {
      raw = readFileSync(params.configPath, 'utf8');
    } catch {
      return false;
    }
    if (!raw.trim()) return false;

    let beforeParsed: TomlTable;
    try {
      beforeParsed = parseToml(raw) as TomlTable;
    } catch {
      return false;
    }

    const mcpServers = asTomlTable(beforeParsed.mcp_servers);
    const entry = mcpServers[CODEX_STATUSLINE_MCP_SERVER_NAME];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const entryRec = entry as Record<string, unknown>;
    if (typeof entryRec.command !== 'string' || !Array.isArray(entryRec.args)) return false;
    if (!entryRec.args.every((item): item is string => typeof item === 'string')) return false;

    const matched = matchManagedStatuslineArgv({
      runtimeToken: entryRec.command,
      args: entryRec.args,
      expectedProvider: 'codex',
      processEnv: params.processEnv,
      platform: params.platform,
    });
    if (!matched) return false;

    const target = resolveManagedChannelStableStatuslineTargetSync({
      channel: matched.channel,
      processEnv: params.processEnv,
      platform: params.platform,
      fallbackRuntimeCommand: matched.runtimeToken,
    });
    if (!target) return false;

    const desiredCommand = target.nodeCommand;
    const desiredArgs = ['--no-warnings', '--no-deprecation', target.launcherPath, 'codex'];
    if (
      entryRec.command === desiredCommand
      && entryRec.args.length === desiredArgs.length
      && entryRec.args.every((v, idx) => v === desiredArgs[idx])
    ) {
      return false;
    }

    const section = findTomlSectionRange(raw, `[mcp_servers.${CODEX_STATUSLINE_MCP_SERVER_NAME}]`);
    if (!section) return false;

    const sectionSlice = raw.slice(section.start, section.end);
    const replacedCommand = sectionSlice.replace(
      /^([ \t]*command[ \t]*=[ \t]*)(?:"(?:\\.|[^"\\])*"|'[^']*')([ \t]*(?:#.*)?)$/m,
      `$1${JSON.stringify(desiredCommand)}$2`,
    );
    const replacedBoth = replacedCommand.replace(
      /^([ \t]*args[ \t]*=[ \t]*)\[[^\]]*\]([ \t]*(?:#.*)?)$/m,
      `$1[ ${desiredArgs.map((a) => JSON.stringify(a)).join(', ')} ]$2`,
    );
    const nextRaw = `${raw.slice(0, section.start)}${replacedBoth}${raw.slice(section.end)}`;
    if (nextRaw === raw) return false;

    try {
      const afterParsed = parseToml(nextRaw) as TomlTable;
      const expectedParsed: TomlTable = JSON.parse(JSON.stringify(beforeParsed)) as TomlTable;
      const expectedServers = asTomlTable(expectedParsed.mcp_servers);
      expectedServers[CODEX_STATUSLINE_MCP_SERVER_NAME] = {
        ...(JSON.parse(JSON.stringify(entry)) as TomlTable),
        command: desiredCommand,
        args: desiredArgs,
      };
      expectedParsed.mcp_servers = expectedServers;
      const normalizedAfter = JSON.parse(JSON.stringify(afterParsed)) as unknown;
      if (!isDeepStrictEqual(normalizedAfter, expectedParsed)) {
        return false;
      }
    } catch {
      return false;
    }

    try {
      if (readFileSync(params.configPath, 'utf8') !== raw) {
        continue;
      }
    } catch {
      return false;
    }

    return writeFileAtomicPreservingSymlink(params.configPath, nextRaw);
  }
  return false;
}

export function collectConfigReferencedManagedCliVersionIds(params?: Readonly<{
  channel?: PublicReleaseRingId;
  homeDir?: string;
  claudeConfigDir?: string;
  codexHome?: string;
  processEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}>): string[] {
  const processEnv = params?.processEnv ?? process.env;
  const platform = params?.platform ?? process.platform;
  const home = params?.homeDir ?? homedir();
  const rawClaudeDir = processEnv.CLAUDE_CONFIG_DIR?.trim();
  const rawCodexHome = processEnv.CODEX_HOME?.trim();
  const claudeConfigDir = params?.claudeConfigDir ?? ((rawClaudeDir ? expandHomeDirPath(rawClaudeDir, processEnv, platform) : '') || join(home, '.claude'));
  const codexHome = params?.codexHome ?? ((rawCodexHome ? expandHomeDirPath(rawCodexHome, processEnv, platform) : '') || join(home, '.codex'));

  const found = new Set<string>();
  const maybeRecord = (entry: Readonly<{ channel: PublicReleaseRingId; versionId: string }> | null) => {
    if (!entry) return;
    if (params?.channel && entry.channel !== params.channel) return;
    found.add(entry.versionId);
  };

  try {
    maybeRecord(
      extractManagedVersionIdFromJsonOrJsonc(
        readFileSync(join(claudeConfigDir, 'settings.json'), 'utf8'),
        'claude',
        processEnv,
        platform,
      ),
    );
  } catch {
    // Missing or unreadable config.
  }

  try {
    maybeRecord(
      extractManagedVersionIdFromJsonOrJsonc(
        readFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'),
        'agy',
        processEnv,
        platform,
      ),
    );
  } catch {
    // Missing or unreadable config.
  }

  try {
    const rawToml = readFileSync(join(codexHome, 'config.toml'), 'utf8');
    const parsedToml = parseToml(rawToml) as TomlTable;
    const mcpServers = asTomlTable(parsedToml.mcp_servers);
    const entry = mcpServers[CODEX_STATUSLINE_MCP_SERVER_NAME];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      if (typeof rec.command === 'string' && Array.isArray(rec.args) && rec.args.every((x): x is string => typeof x === 'string')) {
        const matched = matchManagedStatuslineArgv({
          runtimeToken: rec.command,
          args: rec.args,
          expectedProvider: 'codex',
          processEnv,
          platform,
        });
        if (matched?.versionId) {
          maybeRecord({ channel: matched.channel, versionId: matched.versionId });
        }
      }
    }
  } catch {
    // Missing or unreadable config.
  }

  // Ensure happyHomeDir reference is used if caller passed custom env.
  void resolveHappyHomeDirFromEnvironment(processEnv);
  return [...found];
}

export function repairManagedStatuslineLocalConfigs(params?: Readonly<{
  homeDir?: string;
  claudeConfigDir?: string;
  codexHome?: string;
  processEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}>): InstalledStatuslinesReport {
  const processEnv = params?.processEnv ?? process.env;
  const platform = params?.platform ?? process.platform;
  const home = params?.homeDir ?? homedir();
  const rawClaudeDir = processEnv.CLAUDE_CONFIG_DIR?.trim();
  const rawCodexHome = processEnv.CODEX_HOME?.trim();
  const claudeConfigDir = params?.claudeConfigDir ?? ((rawClaudeDir ? expandHomeDirPath(rawClaudeDir, processEnv, platform) : '') || join(home, '.claude'));
  const codexHome = params?.codexHome ?? ((rawCodexHome ? expandHomeDirPath(rawCodexHome, processEnv, platform) : '') || join(home, '.codex'));

  const claudeSettingsPath = join(claudeConfigDir, 'settings.json');
  const agySettingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json');
  const codexConfigPath = join(codexHome, 'config.toml');

  const claudeUpdated = repairJsonOrJsoncStatuslineFile({
    filePath: claudeSettingsPath,
    expectedProvider: 'claude',
    processEnv,
    platform,
  });
  const agyUpdated = repairJsonOrJsoncStatuslineFile({
    filePath: agySettingsPath,
    expectedProvider: 'agy',
    processEnv,
    platform,
    fallbackMode: 0o600,
  });
  const codexUpdated = repairCodexStatuslineConfigTomlFile({
    configPath: codexConfigPath,
    processEnv,
    platform,
  });

  return {
    claudeSettingsPath,
    claudeUpdated,
    agySettingsPath,
    agyUpdated,
    codexConfigPath,
    codexUpdated,
  };
}

export function reconcileManagedStatuslineOnDaemonStart(params?: Readonly<{
  processEnv?: NodeJS.ProcessEnv;
  currentExecPath?: string;
  argv?: readonly string[];
  moduleRoot?: string;
  platform?: NodeJS.Platform;
}>): void {
  try {
    const processEnv = params?.processEnv ?? process.env;
    const currentExecPath = params?.currentExecPath ?? process.execPath;
    const argv = params?.argv ?? process.argv;
    const moduleRoot = params?.moduleRoot ?? projectPath();
    const platform = params?.platform ?? process.platform;

    const channel = detectRunningManagedCliChannel({
      processEnv,
      currentExecPath,
      argv,
      moduleRoot,
      platform,
    });
    if (channel) {
      ensureInstalledCliStatuslineLauncherSync({ channel, processEnv });
    }
    repairManagedStatuslineLocalConfigs({ processEnv, platform });
  } catch (error) {
    logger.debug('[statusline] Best-effort daemon statusline reconciliation failed', error);
  }
}
