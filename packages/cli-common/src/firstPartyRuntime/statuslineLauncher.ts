import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import type { PublicReleaseRingId } from '@piggercode/release-runtime/releaseRings';

import { joinPathForPathShape } from '../path/pathShape.js';
import { resolveFirstPartyInstallLayout } from './installLayout.js';

export const CLI_STATUSLINE_LAUNCHER_FILENAME = 'statusline.mjs';

const RENAME_RETRYABLE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function isRetryableRenameError(error: unknown): boolean {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : null;
  return typeof code === 'string' && RENAME_RETRYABLE_CODES.has(code);
}

export function resolveInstalledCliStatuslineLauncherPath(params: Readonly<{
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
}> = {}): string {
  const layout = resolveFirstPartyInstallLayout({
    componentId: 'happier-cli',
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  return joinPathForPathShape(layout.installRoot, CLI_STATUSLINE_LAUNCHER_FILENAME);
}

/**
 * Version-independent, junction-free Node ESM launcher placed directly at
 * `<installRoot>/statusline.mjs`. Reads `<installRoot>/current.version` (same
 * marker contract as `resolveJunctionFreeCurrentPath`) and invokes the active
 * version's `cliStatuslineEntrypoint.mjs` in the same Node process.
 */
export function renderCliStatuslineLauncherSource(): string {
  return [
    "import { randomUUID } from 'node:crypto';",
    "import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';",
    "import { homedir } from 'node:os';",
    "import { dirname, isAbsolute, join, resolve } from 'node:path';",
    "import { fileURLToPath, pathToFileURL } from 'node:url';",
    '',
    'const root = dirname(fileURLToPath(import.meta.url));',
    'let args = process.argv.slice(2);',
    "const mode = (args[0] ?? '').trim();",
    "const isCodex = mode === 'codex';",
    "const debug = process.env.PIGGERCODE_STATUSLINE_DEBUG === '1';",
    '',
    'function isSafeVersionSegment(v) {',
    "  return v.length > 0 && v !== '.' && v !== '..' && !v.includes('/') && !v.includes('\\\\') && !v.includes('\\0');",
    '}',
    '',
    'function resolveBaseHomeDir() {',
    "  const envHome = process.platform === 'win32' ? (process.env.USERPROFILE || process.env.HOME) : process.env.HOME;",
    "  const trimmed = typeof envHome === 'string' ? envHome.trim() : '';",
    '  return trimmed.length > 0 ? trimmed : homedir();',
    '}',
    '',
    'function expandTilde(value) {',
    "  if (value === '~') return resolveBaseHomeDir();",
    "  if (value.startsWith('~/') || value.startsWith('~\\\\')) {",
    "    const normalizedRel = value.slice(2).split(/[\\\\/]+/).filter(Boolean).join('/');",
    '    return normalizedRel ? join(resolveBaseHomeDir(), normalizedRel) : resolveBaseHomeDir();',
    '  }',
    '  return value;',
    '}',
    '',
    'function resolveHomeDir() {',
    "  const raw = (process.env.PIGGERCODE_HOME_DIR ?? '').trim();",
    '  if (raw) return expandTilde(raw);',
    "  return join(resolveBaseHomeDir(), '.piggercode');",
    '}',
    '',
    "let initialCwd = '';",
    'try {',
    '  initialCwd = process.cwd();',
    '} catch {',
    "  initialCwd = '';",
    '}',
    'const rawDiagnosticHomeDir = resolveHomeDir();',
    'const diagnosticHomeDir = initialCwd && !isAbsolute(rawDiagnosticHomeDir)',
    '  ? resolve(initialCwd, rawDiagnosticHomeDir)',
    '  : rawDiagnosticHomeDir;',
    "if (process.platform !== 'win32') {",
    "  if (mode === '__refresh-claude-quota' && typeof args[1] === 'string') {",
    '    const expandedArg = expandTilde(args[1].trim());',
    '    if (expandedArg) {',
    '      args = [args[0], !isAbsolute(expandedArg) && initialCwd ? resolve(initialCwd, expandedArg) : expandedArg, ...args.slice(2)];',
    '    }',
    '  }',
    "  if (process.env.CLAUDE_CONFIG_DIR !== undefined && process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR === undefined) {",
    '    process.env.PIGGERCODE_STATUSLINE_RAW_CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;',
    '  }',
    "  for (const key of ['PIGGERCODE_HOME_DIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CACHE_HOME']) {",
    '    const rawVal = process.env[key];',
    "    const trimmedVal = typeof rawVal === 'string' ? rawVal.trim() : '';",
    '    if (trimmedVal) {',
    '      const expandedVal = expandTilde(trimmedVal);',
    '      if (!isAbsolute(expandedVal) && initialCwd) {',
    '        process.env[key] = resolve(initialCwd, expandedVal);',
    '      } else if (expandedVal !== rawVal) {',
    '        process.env[key] = expandedVal;',
    '      }',
    '    }',
    '  }',
    '  try {',
    "    process.chdir('/');",
    '  } catch {',
    '    // Best-effort working directory release.',
    '  }',
    '}',
    '',
    'function recordLastError(phase, err) {',
    '  try {',
    "    const cacheDir = join(diagnosticHomeDir, 'cache', 'statusline');",
    '    mkdirSync(cacheDir, { recursive: true });',
    "    const outPath = join(cacheDir, 'statusline-last-error.json');",
    '    const tmpPath = `${outPath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;',
    '    const payload = {',
    '      at: new Date().toISOString(),',
    '      mode,',
    '      phase,',
    '      root,',
    '      message: err instanceof Error ? err.message : String(err),',
    '    };',
    "    writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\\n`, 'utf8');",
    '    try {',
    '      renameSync(tmpPath, outPath);',
    '    } catch {',
    '      rmSync(tmpPath, { force: true });',
    '    }',
    '  } catch {',
    '    // Diagnostic persistence is best-effort.',
    '  }',
    '}',
    '',
    "let markerId = '';",
    'try {',
    "  markerId = readFileSync(join(root, 'current.version'), 'utf8').trim();",
    '} catch {',
    "  markerId = '';",
    '}',
    '',
    'const target = isSafeVersionSegment(markerId)',
    "  ? join(root, 'versions', markerId, 'package-dist', 'terminal', 'statusline', 'cliStatuslineEntrypoint.mjs')",
    "  : join(root, 'current', 'package-dist', 'terminal', 'statusline', 'cliStatuslineEntrypoint.mjs');",
    '',
    'if (!existsSync(target)) {',
    '  recordLastError("missing_target", `Missing statusline entrypoint: ${target}`);',
    '  if (debug || isCodex) {',
    '    process.stderr.write(`[piggercode-statusline] Missing statusline entrypoint: ${target}\\n`);',
    '    process.exit(1);',
    '  }',
    '  process.exit(0);',
    '}',
    '',
    'try {',
    '  const mod = await import(pathToFileURL(target).href);',
    "  if (typeof mod.runCliStatuslineEntrypoint === 'function') {",
    '    await mod.runCliStatuslineEntrypoint(args);',
    '  }',
    '} catch (err) {',
    '  recordLastError("runtime_error", err);',
    '  if (debug) {',
    '    throw err;',
    '  }',
    '  if (isCodex) {',
    '    process.stderr.write(`[piggercode-statusline] ${err instanceof Error ? err.message : String(err)}\\n`);',
    '    process.exit(1);',
    '  }',
    '  process.exitCode = 0;',
    '}',
    '',
  ].join('\n');
}

export async function ensureInstalledCliStatuslineLauncher(params: Readonly<{
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
  createInstallRoot?: boolean;
}> = {}): Promise<string | null> {
  const layout = resolveFirstPartyInstallLayout({
    componentId: 'happier-cli',
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  if (!params.createInstallRoot && !existsSync(layout.installRoot)) {
    return null;
  }

  const launcherPath = joinPathForPathShape(layout.installRoot, CLI_STATUSLINE_LAUNCHER_FILENAME);
  const expected = renderCliStatuslineLauncherSource();
  const existing = await readFile(launcherPath, 'utf8').catch(() => null);
  if (existing === expected) {
    return launcherPath;
  }

  await mkdir(layout.installRoot, { recursive: true });
  const tempPath = joinPathForPathShape(
    layout.installRoot,
    `.${CLI_STATUSLINE_LAUNCHER_FILENAME}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`,
  );
  try {
    await writeFile(tempPath, expected, { encoding: 'utf8', mode: 0o644 });
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      try {
        await rename(tempPath, launcherPath);
        return launcherPath;
      } catch (error) {
        if (!isRetryableRenameError(error) || attempt === 4) {
          throw error;
        }
        await sleep(20);
      }
    }
    return launcherPath;
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function ensureInstalledCliStatuslineLauncherSync(params: Readonly<{
  channel?: PublicReleaseRingId;
  releaseRing?: PublicReleaseRingId;
  processEnv?: NodeJS.ProcessEnv;
  createInstallRoot?: boolean;
}> = {}): string | null {
  const layout = resolveFirstPartyInstallLayout({
    componentId: 'happier-cli',
    channel: params.channel,
    releaseRing: params.releaseRing,
    processEnv: params.processEnv,
  });
  if (!params.createInstallRoot && !existsSync(layout.installRoot)) {
    return null;
  }

  const launcherPath = joinPathForPathShape(layout.installRoot, CLI_STATUSLINE_LAUNCHER_FILENAME);
  const expected = renderCliStatuslineLauncherSource();
  try {
    if (readFileSync(launcherPath, 'utf8') === expected) {
      return launcherPath;
    }
  } catch {
    // Missing or unreadable; proceed to write.
  }

  mkdirSync(layout.installRoot, { recursive: true });
  const tempPath = joinPathForPathShape(
    layout.installRoot,
    `.${CLI_STATUSLINE_LAUNCHER_FILENAME}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`,
  );
  try {
    writeFileSync(tempPath, expected, { encoding: 'utf8', mode: 0o644 });
    renameSync(tempPath, launcherPath);
    return launcherPath;
  } catch {
    rmSync(tempPath, { force: true });
    return existsSync(launcherPath) ? launcherPath : null;
  }
}
