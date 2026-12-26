export type TextModuleMockOptions = Readonly<{
    translate?: (key: string, params?: Record<string, unknown>) => unknown;
    translateLoose?: (key: string, params?: Record<string, unknown>) => unknown;
    getPreferredLanguage?: () => string;
}>;

export function createTextModuleMock(options: TextModuleMockOptions = {}) {
    const translateKey = options.translate ?? ((key: string, params?: Record<string, unknown>) => (
        params ? { key, params } : key
    ));
    // This text only puts a label before its value: a test sees both, as the user does.
    const translate = (key: string, params?: Record<string, unknown>) => (
        key === 'common.labeled' ? `${params?.label}: ${params?.value}` : translateKey(key, params)
    );
    const translateLoose = options.translateLoose ?? translateKey;
    const getPreferredLanguage = options.getPreferredLanguage ?? (() => 'en');

    return {
        t: translate,
        tLoose: translateLoose,
        getPreferredLanguage,
        resolveDeviceLanguage: () => 'en' as const,
        resolveActiveLanguage: () => 'en' as const,
    };
}

export function installTextModuleMock(options: TextModuleMockOptions = {}) {
    return () => createTextModuleMock(options);
}
