import { describe, expect, it } from 'vitest';

import { readProcessInstanceFingerprintSync } from '@piggercode/cli-common/processInstance';

import { createSessionMetadata } from './createSessionMetadata';
import { PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY } from './sessionConnectedServicesBindingsEnv';

const PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY =
    'PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_V1_JSON';

describe('createSessionMetadata', () => {
    it('publishes the creating process generation alongside its PID for safe startup association', () => {
        const fingerprint = readProcessInstanceFingerprintSync(process.pid);
        expect(fingerprint).not.toBeNull();
        const { metadata } = createSessionMetadata({
            flavor: 'claude', machineId: 'machine-1',
        });
        expect(metadata).toMatchObject({
            hostPid: process.pid,
            hostProcessInstanceFingerprint: fingerprint,
        });
    });

    it('does not seed legacy messageQueueV1 metadata', () => {
        const { metadata } = createSessionMetadata({
            flavor: 'claude',
            machineId: 'machine-1',
        });

        expect((metadata as any).messageQueueV1).toBeUndefined();
    });

    it('seeds sessionConfigOptionOverridesV1 from the daemon-provided environment override', () => {
        const previous = process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON;
        process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON = JSON.stringify({
            v: 1,
            updatedAt: 123,
            overrides: {
                speed: { updatedAt: 123, value: 'fast' },
            },
        });

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            } as any);

            expect((metadata as any).sessionConfigOptionOverridesV1).toEqual({
                v: 1,
                updatedAt: 123,
                overrides: {
                    speed: { updatedAt: 123, value: 'fast' },
                },
            });
            expect((metadata as any).acpConfigOptionOverridesV1).toEqual({
                v: 1,
                updatedAt: 123,
                overrides: {
                    speed: { updatedAt: 123, value: 'fast' },
                },
            });
            expect(process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON).toBeUndefined();
        } finally {
            if (previous === undefined) {
                delete process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON;
            } else {
                process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON = previous;
            }
        }
    });

    it('ignores non-string config option values when seeding daemon-provided overrides', () => {
        const previous = process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON;
        process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON = JSON.stringify({
            v: 1,
            updatedAt: 123,
            overrides: {
                speed: { updatedAt: 123, value: 'fast' },
                telemetry: { updatedAt: 124, value: true },
            },
        });

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            } as any);

            expect((metadata as any).sessionConfigOptionOverridesV1).toEqual({
                v: 1,
                updatedAt: 123,
                overrides: {
                    speed: { updatedAt: 123, value: 'fast' },
                },
            });
            expect((metadata as any).acpConfigOptionOverridesV1).toEqual({
                v: 1,
                updatedAt: 123,
                overrides: {
                    speed: { updatedAt: 123, value: 'fast' },
                },
            });
        } finally {
            if (previous === undefined) {
                delete process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON;
            } else {
                process.env.PIGGERCODE_SESSION_CONFIG_OPTION_OVERRIDES_JSON = previous;
            }
        }
    });

    it('seeds sessionLogPath for developer log discovery', () => {
        const { metadata } = createSessionMetadata({
            flavor: 'claude',
            machineId: 'machine-1',
        } as any);

        expect(typeof (metadata as any).sessionLogPath).toBe('string');
        expect((metadata as any).sessionLogPath).toContain('/logs/');
        expect((metadata as any).sessionLogPath).toContain('.log');
    });

    it('seeds mcpSelectionV1 from the daemon-provided environment override', () => {
        const previous = process.env.PIGGERCODE_SESSION_MCP_SELECTION_JSON;
        process.env.PIGGERCODE_SESSION_MCP_SELECTION_JSON = JSON.stringify({
            v: 1,
            managedServersEnabled: false,
            forceIncludeServerIds: ['server-a'],
            forceExcludeServerIds: ['server-b'],
        });

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            } as any);

            expect((metadata as any).mcpSelectionV1).toEqual({
                v: 1,
                managedServersEnabled: false,
                forceIncludeServerIds: ['server-a'],
                forceExcludeServerIds: ['server-b'],
            });
            expect(process.env.PIGGERCODE_SESSION_MCP_SELECTION_JSON).toBeUndefined();
        } finally {
            if (previous === undefined) {
                delete process.env.PIGGERCODE_SESSION_MCP_SELECTION_JSON;
            } else {
                process.env.PIGGERCODE_SESSION_MCP_SELECTION_JSON = previous;
            }
        }
    });

    it('seeds connected service bindings from the daemon-provided environment override', () => {
        const previous = process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY];
        process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = JSON.stringify({
            v: 1,
            bindingsByServiceId: {
                'openai-codex': {
                    source: 'connected',
                    selection: 'profile',
                    profileId: 'happier',
                },
            },
        });

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            });

            expect((metadata as Record<string, unknown>).connectedServices).toEqual({
                v: 1,
                bindingsByServiceId: {
                    'openai-codex': {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'happier',
                    },
                },
            });
            expect(process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY]).toBeUndefined();
        } finally {
            if (previous === undefined) {
                delete process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY];
            } else {
                process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = previous;
            }
        }
    });

    it('ignores invalid connected service bindings from the daemon-provided environment override', () => {
        const previous = process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY];
        process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = JSON.stringify({
            v: 1,
            bindingsByServiceId: {
                'not-a-service': {
                    source: 'connected',
                    selection: 'profile',
                    profileId: 'happier',
                },
            },
        });

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            });

            expect((metadata as Record<string, unknown>).connectedServices).toBeUndefined();
            expect(process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY]).toBeUndefined();
        } finally {
            if (previous === undefined) {
                delete process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY];
            } else {
                process.env[PIGGERCODE_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY] = previous;
            }
        }
    });

    it('seeds connected service materialization identity from the daemon-provided environment override', () => {
        const previous = process.env[PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY];
        process.env[PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY] = JSON.stringify({
            v: 1,
            id: 'csm_metadata_1',
            createdAtMs: 123,
        });

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            });

            expect((metadata as Record<string, unknown>).connectedServiceMaterializationIdentityV1).toEqual({
                v: 1,
                id: 'csm_metadata_1',
                createdAtMs: 123,
            });
            expect(process.env[PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]).toBeUndefined();
        } finally {
            if (previous === undefined) {
                delete process.env[PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY];
            } else {
                process.env[PIGGERCODE_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY] = previous;
            }
        }
    });

    it('publishes the broker selection identity needed to authorize connected sessions', () => {
        const envKey = 'PIGGERCODE_SESSION_CONNECTED_SERVICE_BROKER_SELECTION_IDENTITY';
        const previous = process.env[envKey];
        process.env[envKey] = 'codex|connected|broker:1|openai-codex:work:acct-1|group:team';

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            });

            expect((metadata as Record<string, unknown>).connectedServiceBrokerSelectionIdentityV1).toBe(
                'codex|connected|broker:1|openai-codex:work:acct-1|group:team',
            );
            expect(process.env[envKey]).toBeUndefined();
        } finally {
            if (previous === undefined) {
                delete process.env[envKey];
            } else {
                process.env[envKey] = previous;
            }
        }
    });

    it('uses the explicit directory for the session path when provided', () => {
        const { metadata } = createSessionMetadata({
            flavor: 'codex',
            machineId: 'machine-1',
            directory: '/tmp/happier-explicit-directory',
        } as any);

        expect(metadata.path).toBe('/tmp/happier-explicit-directory');
    });

    it('prefers the daemon-seeded requested directory over a canonicalized cwd', () => {
        const previousRequestedDirectory = process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY;
        const previousPwd = process.env.PWD;
        process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY = '/tmp/happier-requested-directory';
        process.env.PWD = '/private/tmp/happier-requested-directory';

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            } as any);

            expect(metadata.path).toBe('/tmp/happier-requested-directory');
            expect(process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY).toBeUndefined();
        } finally {
            if (previousRequestedDirectory === undefined) {
                delete process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY;
            } else {
                process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY = previousRequestedDirectory;
            }

            if (previousPwd === undefined) {
                delete process.env.PWD;
            } else {
                process.env.PWD = previousPwd;
            }
        }
    });

    it('publishes the agent and machine workspace roots as one machine-bound mapping', () => {
        const previousRequestedDirectory = process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY;
        const previousMachineDirectory = process.env.PIGGERCODE_SESSION_MACHINE_WORKSPACE_PATH;
        process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY = '/home/coder/project';
        process.env.PIGGERCODE_SESSION_MACHINE_WORKSPACE_PATH = '/Users/alice/project';

        try {
            const { metadata } = createSessionMetadata({
                flavor: 'codex',
                machineId: 'machine-1',
            });

            expect(metadata.path).toBe('/home/coder/project');
            expect(metadata.sessionWorkspaceLocationV1).toEqual({
                v: 1,
                machineId: 'machine-1',
                agentPath: '/home/coder/project',
                machinePath: '/Users/alice/project',
            });
            expect(process.env.PIGGERCODE_SESSION_MACHINE_WORKSPACE_PATH).toBeUndefined();
        } finally {
            if (previousRequestedDirectory === undefined) {
                delete process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY;
            } else {
                process.env.PIGGERCODE_SESSION_REQUESTED_DIRECTORY = previousRequestedDirectory;
            }
            if (previousMachineDirectory === undefined) {
                delete process.env.PIGGERCODE_SESSION_MACHINE_WORKSPACE_PATH;
            } else {
                process.env.PIGGERCODE_SESSION_MACHINE_WORKSPACE_PATH = previousMachineDirectory;
            }
        }
    });
});
