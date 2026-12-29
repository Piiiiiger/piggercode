import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  detectInstallSource,
  packageJsonPathForNodeModules,
} from './self';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS } from '@piggercode/cli-common/firstPartyRuntime';

describe('self command helpers', () => {
  const envScope = createEnvKeyScope(STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS);

  beforeEach(() => {
    envScope.patch({
      PIGGERCODE_PUBLIC_RELEASE_CHANNEL: undefined,
      PIGGERCODE_RELEASE_RING: undefined,
      PIGGERCODE_RELEASE_CHANNEL: undefined,
    });
  });

  afterEach(() => {
    envScope.restore();
  });

  it('builds node_modules package.json path for valid package names', () => {
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: '@piggercode/cli' }))
      .toBe('/tmp/root/node_modules/@piggercode/cli/package.json');
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: 'chalk' }))
      .toBe('/tmp/root/node_modules/chalk/package.json');
  });

  it('rejects traversal-like package names when building node_modules paths', () => {
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: '../evil' })).toBeNull();
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: '@piggercode/../evil' })).toBeNull();
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: './evil' })).toBeNull();
    expect(packageJsonPathForNodeModules({ rootDir: '/tmp/root', packageName: 'pkg/../../evil' })).toBeNull();
  });

  it('detects npm install source from node_modules paths', () => {
    expect(detectInstallSource('/usr/local/lib/node_modules/@piggercode/cli/bin/piggercode.mjs')).toBe('npm');
    expect(detectInstallSource('/Users/me/.nvm/versions/node/v22/lib/node_modules/@piggercode/cli/bin/piggercode.mjs')).toBe('npm');
  });

  it('detects binary install source from standalone executable paths', () => {
    expect(detectInstallSource('/usr/local/bin/happier')).toBe('binary');
    expect(detectInstallSource('/opt/happier/bin/happier')).toBe('binary');
  });
});
