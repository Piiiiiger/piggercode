const path = require('node:path');

// Keep this module dependency-free so it can run in GitHub Actions before `yarn install`.
// We load the canonical release ring catalog from the checked-in CJS entrypoint.
const releaseRings = require(path.resolve(__dirname, '..', '..', 'packages', 'release-runtime', 'releaseRings.cjs'));

// The identity this fork's app shows: the name in titles, menus and copy, the command people type, the
// version in Settings, the coding agents it offers and its source repository (Settings > About).
// The production Android package is this fork's own (dev.piggercode.app, the desktop identifier), so upstream
// store updates never replace it and no upstream deep-link domains are claimed. iOS bundle ids and the other
// rings keep upstream's values.
const APP_BRAND = Object.freeze({
    productName: 'PiggerCode',
    cliCommandName: 'piggercode',
    version: '0.3.101',
    agentIds: Object.freeze(['claude', 'codex', 'agy']),
    repositoryUrl: 'https://github.com/Piiiiiger/piggercode',
});
const { productName } = APP_BRAND;
const { getReleaseRingCatalogEntry, normalizeReleaseRingId } = releaseRings;

function resolveLogicalVariantFromRing(ring) {
    if (ring.expoAppEnv === 'production') return 'production';
    if (ring.expoAppEnv === 'development') return 'development';
    return 'preview';
}

function buildRingBackedConfig(ringId, overrides) {
    const ring = getReleaseRingCatalogEntry(ringId);
    return {
        id: ringId,
        logicalVariant: resolveLogicalVariantFromRing(ring),
        name: overrides.name,
        iosBundleId: overrides.iosBundleId,
        androidPackage: overrides.androidPackage,
        scheme: ring.appScheme,
        updatesChannel: ring.expoUpdatesChannel,
        featurePolicyEnv: ring.embeddedPolicyEnv,
        enableAssociatedDomains: overrides.enableAssociatedDomains,
    };
}

function buildProductionConfig(overrides) {
    const ring = getReleaseRingCatalogEntry('stable');
    return {
        id: 'production',
        logicalVariant: 'production',
        name: overrides.name,
        iosBundleId: overrides.iosBundleId,
        androidPackage: overrides.androidPackage,
        scheme: ring.appScheme,
        updatesChannel: ring.expoUpdatesChannel,
        featurePolicyEnv: ring.embeddedPolicyEnv,
        enableAssociatedDomains: overrides.enableAssociatedDomains,
    };
}

const APP_ENVIRONMENT_CONFIGS = {
    internaldev: buildRingBackedConfig('internaldev', {
        name: `${productName} (internal dev)`,
        iosBundleId: 'dev.happier.app.dev.internal',
        androidPackage: 'dev.happier.app.internaldev',
        enableAssociatedDomains: false,
    }),
    internalpreview: buildRingBackedConfig('internalpreview', {
        name: `${productName} (internal preview)`,
        iosBundleId: 'dev.happier.app.internalpreview',
        androidPackage: 'dev.happier.app.internalpreview',
        enableAssociatedDomains: false,
    }),
    publicdev: buildRingBackedConfig('publicdev', {
        name: `${productName} (dev)`,
        iosBundleId: 'dev.happier.app.publicdev',
        androidPackage: 'dev.happier.app.publicdev',
        enableAssociatedDomains: false,
    }),
    preview: buildRingBackedConfig('preview', {
        name: `${productName} (preview)`,
        iosBundleId: 'dev.happier.app.preview',
        androidPackage: 'dev.happier.app.preview',
        enableAssociatedDomains: false,
    }),
    production: buildProductionConfig({
        name: productName,
        iosBundleId: 'dev.happier.app',
        androidPackage: 'dev.piggercode.app',
        enableAssociatedDomains: false,
    }),
};

function normalizeAppEnvironmentId(raw) {
    const value = String(raw ?? '').trim().toLowerCase();
    if (!value) return '';
    if (Object.prototype.hasOwnProperty.call(APP_ENVIRONMENT_CONFIGS, value)) {
        return value;
    }

    const ring = normalizeReleaseRingId(value);
    if (!ring) return '';
    return ring === 'stable' ? 'production' : ring;
}

function getAppEnvironmentConfig(raw) {
    const normalized = normalizeAppEnvironmentId(raw) || 'internaldev';
    return APP_ENVIRONMENT_CONFIGS[normalized];
}

module.exports = {
    APP_BRAND,
    APP_ENVIRONMENT_CONFIGS,
    getAppEnvironmentConfig,
    normalizeAppEnvironmentId,
};
