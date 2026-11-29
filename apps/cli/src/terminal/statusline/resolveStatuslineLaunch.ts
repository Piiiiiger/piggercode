import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { parse as parseToml, stringify as stringifyToml, type TomlTable, type TomlValue } from 'smol-toml';

import { resolveNodeBackedMcpServerCommand } from '@/mcp/runtime/resolveNodeBackedMcpServerCommand';
import { logger } from '@/ui/logger';

import type { StatuslineProviderKind } from './transcriptSpend';

export type StatuslineProcessSpec = Readonly<{
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
}>;

export const CODEX_STATUSLINE_MCP_SERVER_NAME = 'piggercode_statusline';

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

export async function resolveCliStatuslineProcessSpec(
  provider: StatuslineProviderKind,
): Promise<StatuslineProcessSpec | null> {
  try {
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
  const spec = await resolveCliStatuslineProcessSpec(provider);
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

function writeFileAtomic(filePath: string, content: string, mode?: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, content, mode !== undefined ? { encoding: 'utf8', mode } : 'utf8');
  renameSync(tmp, filePath);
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
  writeFileAtomic(configPath, serialized);
  return true;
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
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  if (serialized === raw) return false;
  writeFileAtomic(filePath, serialized, mode);
  return true;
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
    const next: Record<string, unknown> = {
      ...current,
      statusLine: {
        type: 'command',
        command: claudeCmd,
        padding: 0,
        refreshInterval: 15,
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
    (current) => ({
      ...current,
      statusLine: {
        type: 'command',
        command: agyCmd,
        stack_with_default: false,
      },
    }),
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
