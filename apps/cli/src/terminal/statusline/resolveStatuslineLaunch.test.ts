import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { CODEX_STATUSLINE_MCP_SERVER_NAME } from './codexMcpServerName';
import {
  buildCodexStatuslineOverrideArgs,
  collectConfigReferencedManagedCliVersionIds,
  ensureCodexStatuslineConfigToml,
  formatStatuslineShellCommand,
  installStatuslineIntoLocalConfigs,
  repairManagedStatuslineLocalConfigs,
  resolveCliStatuslineProcessSpec,
  rewriteStaleManagedStatuslineShellCommand,
} from './resolveStatuslineLaunch';

const dirs: string[] = [];
function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pc-sl-launch-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveStatuslineLaunch', () => {
  it('quotes POSIX and Windows shell statusline commands safely including spaces and env vars', () => {
    const posix = formatStatuslineShellCommand(
      {
        command: '/opt/pigger code/node',
        args: ['/opt/pigger code/cliStatuslineEntrypoint.mjs', 'claude'],
        env: { TSX_TSCONFIG_PATH: "/tmp/it's/tsconfig.json" },
      },
      'linux',
    );
    expect(posix).toBe(
      `TSX_TSCONFIG_PATH='/tmp/it'\\''s/tsconfig.json' '/opt/pigger code/node' '/opt/pigger code/cliStatuslineEntrypoint.mjs' 'claude'`,
    );

    const win = formatStatuslineShellCommand(
      {
        command: 'C:\\Program Files\\PiggerCode\\node.exe',
        args: ['C:\\Program Files\\PiggerCode\\cliStatuslineEntrypoint.mjs', 'agy'],
      },
      'win32',
    );
    expect(win).toBe(`"C:\\Program Files\\PiggerCode\\node.exe" "C:\\Program Files\\PiggerCode\\cliStatuslineEntrypoint.mjs" "agy"`);
  });

  it('builds Codex -c override flags and idempotently updates Claude, Agy, and Codex local config files', () => {
    const home = makeDir();
    mkdirSync(join(home, '.claude'), { recursive: true });
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    mkdirSync(join(home, '.codex'), { recursive: true });

    writeFileSync(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({ model: 'opus', tui: 'default', enabledPlugins: { 'ccbar@narcooo': true, 'ccbar-bypass-gradient@narcooo': true } }, null, 2),
    );
    writeFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ model: 'Gemini 4 Carbon (High)' }, null, 2));
    writeFileSync(
      join(home, '.codex', 'config.toml'),
      ['model_provider = "openai"', '', '[tui]', 'screen_reader_detection_done = true', ''].join('\n'),
    );

    const specFor = (p: 'claude' | 'agy' | 'codex') => ({
      command: '/opt/pc/node',
      args: ['/opt/pc/cliStatuslineEntrypoint.mjs', p],
    });

    const first = installStatuslineIntoLocalConfigs({
      claudeSpec: specFor('claude'),
      agySpec: specFor('agy'),
      codexSpec: specFor('codex'),
      homeDir: home,
      platform: 'linux',
    });
    expect(first.claudeUpdated).toBe(true);
    expect(first.agyUpdated).toBe(true);
    expect(first.codexUpdated).toBe(true);

    // Second run is a no-op
    const second = installStatuslineIntoLocalConfigs({
      claudeSpec: specFor('claude'),
      agySpec: specFor('agy'),
      codexSpec: specFor('codex'),
      homeDir: home,
      platform: 'linux',
    });
    expect(second.claudeUpdated).toBe(false);
    expect(second.agyUpdated).toBe(false);
    expect(second.codexUpdated).toBe(false);

    const claudeJson = JSON.parse(readFileSync(first.claudeSettingsPath, 'utf8'));
    expect(claudeJson.model).toBe('opus');
    expect(claudeJson.enabledPlugins).toEqual({
      'ccbar@narcooo': false,
      'ccbar-bypass-gradient@narcooo': true,
    });
    expect(claudeJson.statusLine).toEqual({
      type: 'command',
      command: "'/opt/pc/node' '/opt/pc/cliStatuslineEntrypoint.mjs' 'claude'",
      padding: 0,
      refreshInterval: 15,
    });

    const agyJson = JSON.parse(readFileSync(first.agySettingsPath, 'utf8'));
    expect(agyJson.model).toBe('Gemini 4 Carbon (High)');
    expect(agyJson.statusLine).toEqual({
      type: 'command',
      command: "'/opt/pc/node' '/opt/pc/cliStatuslineEntrypoint.mjs' 'agy'",
      stack_with_default: false,
    });

    const codexToml = readFileSync(first.codexConfigPath, 'utf8');
    expect(codexToml).toContain('model_provider = "openai"');
    expect(codexToml).toContain('tui_extensions_statusline = true');
    expect(codexToml).toContain(CODEX_STATUSLINE_MCP_SERVER_NAME);

    expect(ensureCodexStatuslineConfigToml(join(home, '.codex'), specFor('codex'))).toBe(false);
    // Preserves hand-written comments when statusline entries already match
    const commentedToml = `# User comment stays intact\n${codexToml}`;
    writeFileSync(first.codexConfigPath, commentedToml, 'utf8');
    expect(ensureCodexStatuslineConfigToml(join(home, '.codex'), specFor('codex'))).toBe(false);
    expect(readFileSync(first.codexConfigPath, 'utf8')).toBe(commentedToml);

    expect(buildCodexStatuslineOverrideArgs(specFor('codex'))).toContain(
      `tui.status_line_provider={server="${CODEX_STATUSLINE_MCP_SERVER_NAME}",tool="statusline"}`,
    );

    // Explicit setup preserves user-customized padding & refreshInterval when already present
    writeFileSync(
      first.claudeSettingsPath,
      JSON.stringify({ statusLine: { type: 'command', command: 'old', padding: 3, refreshInterval: 45 } }, null, 2),
    );
    installStatuslineIntoLocalConfigs({
      claudeSpec: specFor('claude'),
      agySpec: specFor('agy'),
      codexSpec: specFor('codex'),
      homeDir: home,
      platform: 'linux',
    });
    const preservedClaude = JSON.parse(readFileSync(first.claudeSettingsPath, 'utf8'));
    expect(preservedClaude.statusLine.padding).toBe(3);
    expect(preservedClaude.statusLine.refreshInterval).toBe(45);
  });

  it('resolves managed CLI installs to direct node + junction-free statusline.mjs and ensures launcher on first upgrade', async () => {
    const home = makeDir();
    const happyHome = join(home, '.piggercode');
    const verEntry = join(happyHome, 'cli', 'versions', '0.3.61', 'package-dist', 'terminal', 'statusline');
    mkdirSync(verEntry, { recursive: true });
    writeFileSync(join(happyHome, 'cli', 'current.version'), '0.3.61\n');
    writeFileSync(join(happyHome, 'cli', 'versions', '0.3.61', 'package-dist', 'index.mjs'), 'export {};\n');
    writeFileSync(join(verEntry, 'cliStatuslineEntrypoint.mjs'), 'export async function runCliStatuslineEntrypoint() {}\n');

    const runtimeBinDir = join(happyHome, 'tools', 'js-runtime', 'current', 'bin');
    const runtimeNodeDir = join(happyHome, 'tools', 'js-runtime', 'current', 'runtime', 'bin');
    mkdirSync(runtimeBinDir, { recursive: true });
    mkdirSync(runtimeNodeDir, { recursive: true });
    const wrapperPath = join(runtimeBinDir, 'happier-js-runtime');
    const directNodePath = join(runtimeNodeDir, 'node');
    writeFileSync(wrapperPath, '#!/bin/sh\n');
    writeFileSync(directNodePath, '#!/bin/sh\n');
    chmodSync(wrapperPath, 0o755);
    chmodSync(directNodePath, 0o755);

    const spec = await resolveCliStatuslineProcessSpec('agy', {
      processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
      currentExecPath: join(happyHome, 'bin', 'piggercode'),
    });

    expect(spec).toEqual({
      command: directNodePath,
      args: ['--no-warnings', '--no-deprecation', join(happyHome, 'cli', 'statusline.mjs'), 'agy'],
    });
  });

  it('self-heals symlinked JSON, JSONC, and commented TOML configs without touching custom commands or plugins', () => {
    const home = makeDir();
    const happyHome = join(home, '.piggercode');
    const verEntry = join(happyHome, 'cli', 'versions', '0.3.61', 'package-dist', 'terminal', 'statusline');
    mkdirSync(verEntry, { recursive: true });
    writeFileSync(join(happyHome, 'cli', 'current.version'), '0.3.61\n');
    writeFileSync(join(happyHome, 'cli', 'versions', '0.3.61', 'package-dist', 'index.mjs'), 'export {};\n');
    writeFileSync(join(verEntry, 'cliStatuslineEntrypoint.mjs'), 'export async function runCliStatuslineEntrypoint() {}\n');

    const runtimeNodeDir = join(happyHome, 'tools', 'js-runtime', 'current', 'runtime', 'bin');
    mkdirSync(runtimeNodeDir, { recursive: true });
    const directNodePath = join(runtimeNodeDir, 'node');
    writeFileSync(directNodePath, '#!/bin/sh\n');
    chmodSync(directNodePath, 0o755);

    const wrapperPath = join(happyHome, 'tools', 'js-runtime', 'current', 'bin', 'happier-js-runtime');
    const staleEntrypoint = join(happyHome, 'cli', 'versions', '0.3.56', 'package-dist', 'terminal', 'statusline', 'cliStatuslineEntrypoint.mjs');

    // 1. Symlinked ~/.claude/settings.json
    const dotfilesDir = join(home, 'dotfiles');
    mkdirSync(dotfilesDir, { recursive: true });
    mkdirSync(join(home, '.claude'), { recursive: true });
    const realClaudeSettings = join(dotfilesDir, 'claude-settings.json');
    writeFileSync(
      realClaudeSettings,
      JSON.stringify(
        {
          model: 'opus',
          enabledPlugins: { 'ccbar@narcooo': true },
          statusLine: {
            type: 'command',
            command: `'${wrapperPath}' '--no-warnings' '--no-deprecation' '${staleEntrypoint}' 'claude'`,
            padding: 2,
            refreshInterval: 30,
          },
        },
        null,
        2,
      ),
    );
    const claudeLinkPath = join(home, '.claude', 'settings.json');
    symlinkSync(realClaudeSettings, claudeLinkPath);

    // 2. JSONC ~/.gemini/antigravity-cli/settings.json with comments
    mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    const agySettingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json');
    writeFileSync(
      agySettingsPath,
      [
        '{',
        '  // Keep user comment in agy settings',
        '  "model": "Gemini 4 Carbon (High)",',
        '  "statusLine": {',
        '    "type": "command",',
        `    "command": "'${wrapperPath}' '--no-warnings' '--no-deprecation' '${staleEntrypoint}' 'agy'",`,
        '    "stack_with_default": false',
        '  }',
        '}',
        '',
      ].join('\n'),
    );

    // 3. Commented ~/.codex/config.toml with literal string
    mkdirSync(join(home, '.codex'), { recursive: true });
    const codexConfigPath = join(home, '.codex', 'config.toml');
    writeFileSync(
      codexConfigPath,
      [
        '# Top user comment',
        'model_provider = "openai"',
        '',
        '[features]',
        'tui_extensions_statusline = true',
        '',
        '[mcp_servers.piggercode_statusline]',
        `command = '${wrapperPath}'`,
        `args = [ '--no-warnings', '--no-deprecation', '${staleEntrypoint}', 'codex' ]`,
        '',
        '[tui.status_line_provider]',
        'server = "piggercode_statusline"',
        'tool = "statusline"',
        '',
      ].join('\n'),
    );

    const referencedBefore = collectConfigReferencedManagedCliVersionIds({
      channel: 'stable',
      homeDir: home,
      processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
    });
    expect(referencedBefore).toEqual(['0.3.56']);

    const repaired = repairManagedStatuslineLocalConfigs({
      homeDir: home,
      processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
      platform: 'linux',
    });
    expect(repaired.claudeUpdated).toBe(true);
    expect(repaired.agyUpdated).toBe(true);
    expect(repaired.codexUpdated).toBe(true);

    // Symlink preserved, ccbar untouched, padding/refreshInterval preserved
    expect(lstatSync(claudeLinkPath).isSymbolicLink()).toBe(true);
    const repairedClaude = JSON.parse(readFileSync(realClaudeSettings, 'utf8'));
    const expectedLauncher = join(happyHome, 'cli', 'statusline.mjs');
    expect(repairedClaude.enabledPlugins).toEqual({ 'ccbar@narcooo': true });
    expect(repairedClaude.statusLine).toEqual({
      type: 'command',
      command: `'${directNodePath}' '--no-warnings' '--no-deprecation' '${expectedLauncher}' 'claude'`,
      padding: 2,
      refreshInterval: 30,
    });

    // JSONC comment preserved in agy settings
    const repairedAgyRaw = readFileSync(agySettingsPath, 'utf8');
    expect(repairedAgyRaw).toContain('// Keep user comment in agy settings');
    expect(repairedAgyRaw).toContain(expectedLauncher);
    expect(repairedAgyRaw).not.toContain('0.3.56');

    // TOML comment preserved in Codex config
    const repairedCodexRaw = readFileSync(codexConfigPath, 'utf8');
    expect(repairedCodexRaw).toContain('# Top user comment');
    expect(repairedCodexRaw).toContain(expectedLauncher);
    expect(repairedCodexRaw).not.toContain('0.3.56');

    // Second run is idempotent no-op
    const second = repairManagedStatuslineLocalConfigs({
      homeDir: home,
      processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
      platform: 'linux',
    });
    expect(second).toEqual({
      claudeSettingsPath: claudeLinkPath,
      claudeUpdated: false,
      agySettingsPath,
      agyUpdated: false,
      codexConfigPath,
      codexUpdated: false,
    });

    // Composite / user-wrapped commands and unquoted multi-line scripts are never rewritten
    const compositeCmd = `'${wrapperPath}' '${staleEntrypoint}' 'claude' | sed 's/x/y/'`;
    expect(
      rewriteStaleManagedStatuslineShellCommand(compositeCmd, {
        expectedProvider: 'claude',
        processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
        platform: 'linux',
      }),
    ).toBeNull();

    for (const newlineInjected of [
      `\n'${wrapperPath}' '${staleEntrypoint}' 'agy'`,
      `'${wrapperPath}' '${staleEntrypoint}' 'agy'\n`,
      `'${wrapperPath}'\n'${staleEntrypoint}' 'agy'`,
      `'${wrapperPath}' '${staleEntrypoint}'\n 'agy'`,
      `'${wrapperPath}' '${staleEntrypoint}'\r 'agy'`,
    ]) {
      expect(
        rewriteStaleManagedStatuslineShellCommand(newlineInjected, {
          expectedProvider: 'agy',
          processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
          platform: 'linux',
        }),
      ).toBeNull();
    }

    // Horizontal padding (spaces/tabs) still matches cleanly
    expect(
      rewriteStaleManagedStatuslineShellCommand(` \t '${wrapperPath}' '${staleEntrypoint}' 'agy' \t `, {
        expectedProvider: 'agy',
        processEnv: { ...process.env, PIGGERCODE_HOME_DIR: happyHome },
        platform: 'linux',
      }),
    ).toBe(`'${directNodePath}' '--no-warnings' '--no-deprecation' '${expectedLauncher}' 'agy'`);
  });
});
