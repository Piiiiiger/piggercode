import * as React from 'react';
import { Platform } from 'react-native';

import { useLocalSetting } from '@/sync/store/hooks';

import {
    ensureOverrideStyleElement,
    observeWebUnistylesFontMetricSources,
    scanDocumentForUnistylesFontMetrics,
    setRootCssVar,
    syncOverrideStyleElement,
    type UnistylesFontMetric,
} from './webUnistylesFontOverrides';

let webOverrideObserverInstalled = false;
/** At the normal text size there is nothing to scale, so nothing to look for in the page's styles. */
let scalesText = false;
const webUnistylesFontMetricsCache = new Map<string, UnistylesFontMetric>();

function sync() {
    try {
        const added = scanDocumentForUnistylesFontMetrics(document, webUnistylesFontMetricsCache);
        if (added <= 0) return;
        syncOverrideStyleElement(ensureOverrideStyleElement(document), webUnistylesFontMetricsCache);
    } catch {
        // best-effort only
    }
}

function scheduleSync() {
    if (!scalesText || typeof document === 'undefined') return;
    const g = globalThis as any;
    if (g.__PIGGERCODE_WEB_UI_FONT_SCALE_SYNC_SCHEDULED__) return;
    g.__PIGGERCODE_WEB_UI_FONT_SCALE_SYNC_SCHEDULED__ = true;

    const run = () => {
        g.__PIGGERCODE_WEB_UI_FONT_SCALE_SYNC_SCHEDULED__ = false;
        sync();
    };

    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(run);
        return;
    }
    setTimeout(run, 0);
}

/** Adding a rule changes no DOM node, so nothing else tells of it. */
function scheduleSyncOnInsertRule(type: Readonly<{ prototype: { insertRule?: (...args: any[]) => number } }> | undefined) {
    const prototype = type?.prototype;
    const original = prototype?.insertRule;
    if (!prototype || typeof original !== 'function') return;
    prototype.insertRule = function patchedInsertRule(this: unknown, ...args: any[]) {
        const result = original.apply(this, args);
        scheduleSync();
        return result;
    };
}

function installObserverOnce() {
    if (webOverrideObserverInstalled) return;
    if (typeof document === 'undefined') return;

    webOverrideObserverInstalled = true;

    try {
        // CSS-in-JS engines add their rules to a sheet, and Unistyles to a group of rules inside one.
        const g = globalThis as any;
        if (!g.__PIGGERCODE_WEB_UI_FONT_SCALE_INSERT_RULE_PATCHED__) {
            g.__PIGGERCODE_WEB_UI_FONT_SCALE_INSERT_RULE_PATCHED__ = true;
            scheduleSyncOnInsertRule(g.CSSStyleSheet);
            scheduleSyncOnInsertRule(g.CSSGroupingRule);
        }

        // Fallback: observe bounded stylesheet source changes in case the engine swaps sheets.
        observeWebUnistylesFontMetricSources(document, scheduleSync);
    } catch {
        // ignore
    }
}

/**
 * Web-only: Unistyles compiles all styles of a text into a CSS class, also the ones a component writes as plain numbers, so
 * the page scales the classes and `Text` leaves the numbers alone.
 *
 * This hook:
 * - sets a root CSS variable for the chosen UI font scale
 * - generates an override stylesheet that scales `.unistyles_*` font rules via `calc(... * var(--scale))`
 * - keeps the override sheet up-to-date as new Unistyles classes are injected at runtime
 */
export function useWebUiFontScale() {
    const scale = useLocalSetting('uiFontScale');

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        if (typeof document === 'undefined') return;
        setRootCssVar(document, scale);
        scalesText = scale !== 1;
        if (!scalesText) return;
        installObserverOnce();
        sync();

        // In practice, Unistyles can inject styles a tick after mount/render; do a couple extra passes.
        scheduleSync();
        const t = setTimeout(scheduleSync, 50);
        return () => clearTimeout(t);
    }, [scale]);
}
