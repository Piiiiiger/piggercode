import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildCodexStatuslineOverrideArgs,
  CODEX_STATUSLINE_MCP_SERVER_NAME,
  ensureCodexStatuslineConfigToml,
  formatStatuslineShellCommand,
  installStatuslineIntoLocalConfigs,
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
  });
});
