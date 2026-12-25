#!/usr/bin/env node

/**
 * CLI entry point for piggercode command
 *
 * Simple argument parsing without any CLI framework dependencies
 */

import { dispatchCli } from '@/cli/dispatch';
import { readCliProcessArgs, parseCliArgs } from '@/cli/parseArgs';
import { initToolTraceIfEnabled } from '@/agent/tools/trace/toolTrace';
import axios from 'axios';
import { configuration } from '@/configuration';
import { maybeAutoUpdateNotice } from '@/cli/runtime/update/autoUpdateNotice';
import { maybeReexecToRuntime } from '@/cli/runtime/update/runtimeReexec';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import packageJson from '../package.json';
import { resolveNpmPackageNameOverride } from '@piggercode/cli-common/update';
import { installAxiosProxySupport } from '@/utils/proxy/axiosProxy';
import { ensureWindowsUtf8CodePage } from '@/utils/platform/windows/ensureWindowsUtf8CodePage';
import { installConsoleWriteErrorGuards, shouldInstallConsoleWriteErrorGuards } from '@/utils/writeConsoleBestEffort';
import { logger } from '@/ui/logger';
import { applyStackSessionPriority } from '@/utils/process/applyStackSessionPriority';
import { fail } from '@piggercode/cli-common/output';

async function main() {
  // The service starts sessions with node's --no-deprecation, which also makes this property read-only. The compiled
  // program has no such flags: what a library's use of an old Node function prints would stand in the user's window.
  if (!process.noDeprecation) process.noDeprecation = true;
  applyStackSessionPriority();
  // Best-effort Windows console hardening for Unicode output (workaround for upstream reports of mojibake when
  // launching via npm-generated wrappers). Opt-out via PIGGERCODE_WINDOWS_UTF8_CODEPAGE=0.
  ensureWindowsUtf8CodePage();
  if (shouldInstallConsoleWriteErrorGuards({ processVersions: process.versions })) {
    installConsoleWriteErrorGuards();
  }
  initToolTraceIfEnabled();
  installAxiosProxySupport({ axios, env: process.env });
  const cliRootDir = dirname(dirname(fileURLToPath(import.meta.url)));
  const normalizedArgv = readCliProcessArgs();
  const updatePackageName = resolveNpmPackageNameOverride({
    envValue: process.env.PIGGERCODE_CLI_UPDATE_PACKAGE_NAME,
    fallback: packageJson.name,
  });
  await maybeReexecToRuntime({
    argv: normalizedArgv,
    cliRootDir,
    homeDir: configuration.happyHomeDir,
    publicReleaseRing: configuration.publicReleaseRing,
    packageName: updatePackageName,
    env: process.env,
  });
  maybeAutoUpdateNotice({
    argv: normalizedArgv,
    isTTY: Boolean(process.stderr.isTTY),
    homeDir: configuration.happyHomeDir,
    cliRootDir,
    env: process.env,
    publicReleaseRing: configuration.publicReleaseRing,
  });
  const { args, terminalRuntime } = parseCliArgs(normalizedArgv);
  await dispatchCli({ args, terminalRuntime, rawArgv: process.argv });
}

if (process.env.PIGGERCODE_CLI_DIST_INTEGRITY_PROBE !== '1') {
  void main().catch((error) => {
    logger.fatal(error);
    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    if (process.env.DEBUG) {
      console.error(error);
    }
    process.exitCode = 1;
  });
}
