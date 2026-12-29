import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveCliRuntimeAssetPathFromModuleUrl } from './resolveCliRuntimeAssetPath';

describe('resolveCliRuntimeAssetPath', () => {
  const originalExecPathDescriptor = Object.getOwnPropertyDescriptor(process, 'execPath');

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('@/projectPath');
    if (originalExecPathDescriptor) {
      Object.defineProperty(process, 'execPath', originalExecPathDescriptor);
    }
  });

  it('uses the executable directory when running as a self-contained binary', async () => {
    vi.doMock('@/projectPath', () => ({
      projectPath: () => '/repo/apps/cli',
      projectPathFromModuleUrl: () => '/repo/apps/cli',
    }));
    if (originalExecPathDescriptor) {
      Object.defineProperty(process, 'execPath', {
        ...originalExecPathDescriptor,
        value: '/runtime/payload/happier',
      });
    }

    const { resolveCliRuntimeAssetPath } = await import('./resolveCliRuntimeAssetPath');

    expect(resolveCliRuntimeAssetPath('scripts', 'terminal_launch_spec_runner.cjs')).toBe(
      '/runtime/payload/scripts/terminal_launch_spec_runner.cjs',
    );
  });

  it('uses the project root when running under a JavaScript runtime', async () => {
    vi.doMock('@/projectPath', () => ({
      projectPath: () => '/repo/apps/cli',
      projectPathFromModuleUrl: () => '/repo/apps/cli',
    }));
    if (originalExecPathDescriptor) {
      Object.defineProperty(process, 'execPath', {
        ...originalExecPathDescriptor,
        value: '/usr/local/bin/node',
      });
    }

    const { resolveCliRuntimeAssetPath } = await import('./resolveCliRuntimeAssetPath');

    expect(resolveCliRuntimeAssetPath('scripts', 'terminal_launch_spec_runner.cjs')).toBe(
      '/repo/apps/cli/scripts/terminal_launch_spec_runner.cjs',
    );
  });

  it('uses the installed cli current payload when launched from the stable shim path', async () => {
    vi.doMock('@/projectPath', () => ({
      projectPath: () => '/repo/apps/cli',
      projectPathFromModuleUrl: () => '/repo/apps/cli',
    }));
    if (originalExecPathDescriptor) {
      Object.defineProperty(process, 'execPath', {
        ...originalExecPathDescriptor,
        value: '/Users/test/.piggercode/bin/piggercode',
      });
    }

    const { resolveCliRuntimeAssetPath } = await import('./resolveCliRuntimeAssetPath');

    expect(resolveCliRuntimeAssetPath('scripts', 'terminal_launch_spec_runner.cjs')).toBe(
      '/Users/test/.piggercode/cli/current/scripts/terminal_launch_spec_runner.cjs',
    );
  });

  it('uses the installed preview cli current payload when launched from the preview shim path', async () => {
    vi.doMock('@/projectPath', () => ({
      projectPath: () => '/repo/apps/cli',
      projectPathFromModuleUrl: () => '/repo/apps/cli',
    }));
    if (originalExecPathDescriptor) {
      Object.defineProperty(process, 'execPath', {
        ...originalExecPathDescriptor,
        value: '/Users/test/.piggercode/bin/hprev',
      });
    }

    const { resolveCliRuntimeAssetPath } = await import('./resolveCliRuntimeAssetPath');

    expect(resolveCliRuntimeAssetPath('tools', 'unpacked', 'zellij')).toBe(
      '/Users/test/.piggercode/cli-preview/current/tools/unpacked/zellij',
    );
  });
});

describe('resolveCliRuntimeAssetPathFromModuleUrl', () => {
  it('keeps source and normal dist launches anchored at the CLI package root', () => {
    const sourceResolved = resolveCliRuntimeAssetPathFromModuleUrl(
      pathToFileURL(join(process.cwd(), 'src', 'runtime', 'assets', 'resolveCliRuntimeAssetPath.ts')).href,
      'scripts',
      'terminal_launch_spec_runner.cjs',
    );
    const distResolved = resolveCliRuntimeAssetPathFromModuleUrl(
      pathToFileURL(join(process.cwd(), 'dist', 'api-test.mjs')).href,
      'scripts',
      'terminal_launch_spec_runner.cjs',
    );

    expect(sourceResolved).toBe(join(process.cwd(), 'scripts', 'terminal_launch_spec_runner.cjs'));
    expect(distResolved).toBe(join(process.cwd(), 'scripts', 'terminal_launch_spec_runner.cjs'));
  });
});
