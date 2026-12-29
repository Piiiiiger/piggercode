import { configDefaults, defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

import dotenv from 'dotenv'
import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating'
import {
    workspacePackageAliases,
    workspacePackageOptimizationExcludes,
    workspacePackageSourcesPlugin,
} from './scripts/vitestWorkspacePackageResolution'

const testEnv = dotenv.config({
    path: '.env.integration-test'
}).parsed

const mergedTestEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ...testEnv,
};

if (mergedTestEnv.PIGGERCODE_SERVER_URL && !mergedTestEnv.PIGGERCODE_WEBAPP_URL) {
    mergedTestEnv.PIGGERCODE_WEBAPP_URL = mergedTestEnv.PIGGERCODE_SERVER_URL;
}

// Tests run as a machine that names its built-in relay (the address is not part of the source).
mergedTestEnv.PIGGERCODE_BUILTIN_RELAY_URL ??= 'https://relay.example.test';

// CLI tests should not inherit embedded build-policy gating (set in CI).
// Clear it by default so feature tests can opt-in explicitly per case.
mergedTestEnv.PIGGERCODE_FEATURE_POLICY_ENV = '';

export default defineConfig({
    optimizeDeps: {
        exclude: workspacePackageOptimizationExcludes,
    },
    test: {
        // Keep per-file module isolation so cross-file mocks/env mutations cannot leak.
        // This matches our integration suite configuration and prevents order-dependent failures.
        isolate: true,
        // Multiple CLI unit tests mutate `process.env.PIGGERCODE_HOME_DIR` / config at runtime.
        // Running them in isolated forked processes prevents cross-file env races.
        pool: 'forks',
        globals: false,
        environment: 'node',
        // The first import of a large module graph counts against the test that makes it, and takes over a minute on a
        // busy computer. The limit is for tests that hang.
        testTimeout: 120_000,
        hookTimeout: 120_000,
        passWithNoTests: true,
        setupFiles: ['./src/vitestSetup.ts'],
        include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
        exclude: [
            ...configDefaults.exclude,
            '**/*.slow.test.ts',
            '**/*.integration.test.ts',
            '**/*.real.integration.test.ts',
            '**/*.integration.spec.ts',
            '**/*.e2e.test.ts',
            ...resolveVitestFeatureTestExcludeGlobs(process.env),
        ],
        globalSetup: ['./src/test-setup.unit.ts'],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json', 'html'],
            exclude: [
                'node_modules/**',
                'dist/**',
                '**/*.d.ts',
                '**/*.config.*',
                '**/mockData/**',
            ],
        },
        env: {
            ...mergedTestEnv,
        }
    },
    resolve: {
        alias: [...workspacePackageAliases, { find: '@', replacement: resolve('./src') }],
    },
    plugins: [workspacePackageSourcesPlugin],
})
