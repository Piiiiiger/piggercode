import { FeaturesResponseSchema, type FeaturesResponse } from '@piggercode/protocol';
import { RPC_ERROR_CODES } from '@piggercode/protocol/rpc';
import { describe, expect, it } from 'vitest';

function createServerFeaturesResponse(partial?: Readonly<{
    features?: unknown;
    capabilities?: unknown;
}>): FeaturesResponse {
    return FeaturesResponseSchema.parse({
        features: {
            machines: {
                enabled: true,
                transfer: {
                    enabled: true,
                    directPeer: {
                        enabled: false,
                    },
                    serverRouted: {
                        enabled: true,
                    },
                },
            },
            ...(partial?.features ?? {}),
        },
        capabilities: {
            ...(partial?.capabilities ?? {}),
        },
    });
}

describe('resolveTransferAvailability', () => {
    it('selects the server-routed stream when session RPC is available and the payload is within the server-routed size limit', async () => {
        const { resolveSessionRelayTransferAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionRelayTransferAvailability({
            serverId: 'server-1',
            sessionRpcAvailable: true,
            sessionRpcTransferSizeBytes: 128,
            serverFeatures: createServerFeaturesResponse({
                features: {
                    machines: {
                        enabled: true,
                        transfer: {
                            enabled: true,
                            serverRouted: {
                                enabled: true,
                            },
                        },
                    },
                },
                capabilities: {
                    machines: {
                        transfer: {
                            serverRouted: {
                                maxBytes: 256,
                            },
                        },
                    },
                },
            }),
        })).toEqual({
            kind: 'selected',
            route: {
                kind: 'server_routed_stream',
                serverId: 'server-1',
            },
        });
    });

    it('fails closed for session relay when session RPC is unavailable', async () => {
        const { INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR, resolveSessionRelayTransferAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionRelayTransferAvailability({
            serverId: 'server-1',
            sessionRpcAvailable: false,
            sessionRpcTransferSizeBytes: 128,
            serverFeatures: null,
        })).toEqual({
            kind: 'unavailable',
            response: {
                success: false,
                error: INACTIVE_SESSION_RPC_UNAVAILABLE_ERROR,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        });
    });

    it('fails closed for session relay when the server transfer policy snapshot is unavailable for a sized transfer', async () => {
        const { SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR, resolveSessionRelayTransferAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionRelayTransferAvailability({
            serverId: 'server-1',
            sessionRpcAvailable: true,
            sessionRpcTransferSizeBytes: 128,
            serverFeatures: null,
        })).toEqual({
            kind: 'unavailable',
            response: {
                success: false,
                error: SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        });
    });

    it('fails closed for session relay when the payload exceeds the server-routed size limit', async () => {
        const { resolveSessionRelayTransferAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionRelayTransferAvailability({
            serverId: 'server-1',
            sessionRpcAvailable: true,
            sessionRpcTransferSizeBytes: 512,
            serverFeatures: createServerFeaturesResponse({
                capabilities: { machines: { transfer: { serverRouted: { maxBytes: 256 } } } },
            }),
        })).toEqual({
            kind: 'unavailable',
            response: {
                success: false,
                error: 'File exceeds the server-routed transfer size limit',
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        });
    });

    it('fails closed for session relay when server-routed transfer is explicitly disabled', async () => {
        const { SERVER_ROUTED_TRANSFER_DISABLED_ERROR, resolveSessionRelayTransferAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionRelayTransferAvailability({
            serverId: 'server-1',
            sessionRpcAvailable: true,
            sessionRpcTransferSizeBytes: 128,
            serverFeatures: createServerFeaturesResponse({
                features: {
                    machines: {
                        enabled: true,
                        transfer: {
                            enabled: true,
                            directPeer: {
                                enabled: false,
                            },
                            serverRouted: {
                                enabled: false,
                            },
                        },
                    },
                },
            }),
        })).toEqual({
            kind: 'unavailable',
            response: {
                success: false,
                error: SERVER_ROUTED_TRANSFER_DISABLED_ERROR,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        });
    });

    it('selects the direct machine RPC route when machine target is available and a server feature snapshot is present', async () => {
        const { resolveSessionFileTransferRouteAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionFileTransferRouteAvailability({
            serverId: 'server-1',
            machineTargetAvailable: true,
            sessionRpcAvailable: false,
            sessionRpcTransferSizeBytes: 128,
            serverFeatures: createServerFeaturesResponse({
                features: {
                    machines: {
                        enabled: true,
                        transfer: {
                            enabled: true,
                            serverRouted: {
                                enabled: true,
                            },
                        },
                    },
                },
                capabilities: {
                    machines: {
                        transfer: {
                            serverRouted: {
                                maxBytes: 256,
                            },
                        },
                    },
                },
            }),
        })).toEqual({
            kind: 'selected',
            route: {
                kind: 'machine_rpc_direct',
            },
        });
    });

    it('fails closed for session file transfer when the payload exceeds the server-routed size limit (even if machine target is available)', async () => {
        const { resolveSessionFileTransferRouteAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionFileTransferRouteAvailability({
            serverId: 'server-1',
            machineTargetAvailable: true,
            sessionRpcAvailable: true,
            sessionRpcTransferSizeBytes: 512,
            serverFeatures: createServerFeaturesResponse({
                capabilities: { machines: { transfer: { serverRouted: { maxBytes: 256 } } } },
            }),
        })).toEqual({
            kind: 'unavailable',
            response: {
                success: false,
                error: 'File exceeds the server-routed transfer size limit',
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        });
    });

    it('fails closed for session file transfer when the server transfer policy snapshot is unavailable for a sized transfer (even if machine target is available)', async () => {
        const { SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR, resolveSessionFileTransferRouteAvailability } = await import('./resolveTransferAvailability');

        expect(resolveSessionFileTransferRouteAvailability({
            serverId: 'server-1',
            machineTargetAvailable: true,
            sessionRpcAvailable: true,
            sessionRpcTransferSizeBytes: 128,
            serverFeatures: null,
        })).toEqual({
            kind: 'unavailable',
            response: {
                success: false,
                error: SERVER_TRANSFER_POLICY_UNAVAILABLE_ERROR,
                errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
            },
        });
    });
});
