import React from 'react';
import { View, ViewStyle, Linking, Platform, Pressable } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { type AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { type SavedSecret } from '@/sync/domains/settings/savedSecretTypes';
import { normalizeProfileDefaultPermissionMode, type PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { getPermissionModeLabelForAgentType, getPermissionModeOptionsForAgentType, normalizePermissionModeForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { getBuiltInProfileDocumentation } from '@/sync/domains/profiles/profileDocumentation';
import { EnvironmentVariablesList } from '@/components/profiles/environmentVariables/EnvironmentVariablesList';
import { useSetting, useSettings, useAllMachines, useMachine, useSettingMutable } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { isMachineOnline } from '@/utils/sessions/machineUtils';
import { layout } from '@/components/ui/layout/layout';
import { SecretRequirementModal, type SecretRequirementModalResult } from '@/components/secrets/requirements';
import { parseEnvVarTemplate } from '@/utils/profiles/envVarTemplate';
import { useEnabledAgentIds } from '@/agents/hooks/useEnabledAgentIds';
import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { getResolvedBackendCatalogEntries, type ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { buildBackendTargetKey } from '@piggercode/protocol';
import { MachinePreviewModal } from './MachinePreviewModal';
import {
    isProfileCompatibleWithResolvedBackendEntry,
    readProfileTargetKeyValueForEntry,
    stripLegacyProviderSentinelTargetKeys,
} from './profileBackendEntryStorage';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Icon } from '@/components/ui/icons/Icon';

function stripUndefinedRecordValues<TValue>(
    record: Readonly<Record<string, TValue | undefined>>,
): Record<string, TValue> {
    const next: Record<string, TValue> = {};
    for (const [key, value] of Object.entries(record)) {
        if (value !== undefined) {
            next[key] = value;
        }
    }
    return next;
}


export interface ProfileEditFormProps {
    profile: AIBackendProfile;
    machineId: string | null;
    /**
     * Return true when the profile was successfully saved.
     * Return false when saving failed (e.g. validation error).
     */
    onSave: (profile: AIBackendProfile, secretBindings: Readonly<Record<string, string>>) => boolean;
    onCancel: () => void;
    onDirtyChange?: (isDirty: boolean) => void;
    containerStyle?: ViewStyle;
    saveRef?: React.MutableRefObject<(() => boolean) | null>;
}

export function ProfileEditForm({
    profile,
    machineId,
    onSave,
    onCancel,
    onDirtyChange,
    containerStyle,
    saveRef,
}: ProfileEditFormProps) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const routeParams = useLocalSearchParams<{ previewMachineId?: string | string[] }>();
    const previewMachineIdParam = Array.isArray(routeParams.previewMachineId) ? routeParams.previewMachineId[0] : routeParams.previewMachineId;
    const styles = stylesheet;
    const popoverBoundaryRef = React.useRef<any>(null);
    const enabledAgentIds = useEnabledAgentIds();
    const machines = useAllMachines();
    const settings = useSettings();
    const [favoriteMachines, setFavoriteMachines] = useSettingMutable('favoriteMachines');
    const [secrets, setSecrets] = useSettingMutable('secrets');
    const secretBindingsByProfileId = useSetting('secretBindingsByProfileId');
    const routeMachine = machineId;
    const [previewMachineId, setPreviewMachineId] = React.useState<string | null>(routeMachine);

    React.useEffect(() => {
        setPreviewMachineId(routeMachine);
    }, [routeMachine]);

    React.useEffect(() => {
        if (routeMachine) return;
        if (typeof previewMachineIdParam !== 'string') return;
        const trimmed = previewMachineIdParam.trim();
        if (trimmed.length === 0) {
            setPreviewMachineId(null);
            return;
        }
        setPreviewMachineId(trimmed);
    }, [previewMachineIdParam, routeMachine]);

    const resolvedMachineId = routeMachine ?? previewMachineId;
    const resolvedMachine = useMachine(resolvedMachineId ?? '');
    const backendEnabledByTargetKey = settings.backendEnabledByTargetKey;
    const resolvedBackendEntries = React.useMemo(() => {
        return getResolvedBackendCatalogEntries({
            enabledAgentIds,
            backendEnabledByTargetKey,
        });
    }, [backendEnabledByTargetKey, enabledAgentIds]);

    const getPermissionAgentIdForEntry = React.useCallback((entry: ResolvedBackendCatalogEntry): AgentId => {
        return entry.builtInAgentId ?? entry.iconAgentId;
    }, []);

    const toggleFavoriteMachineId = React.useCallback((machineIdToToggle: string) => {
        if (favoriteMachines.includes(machineIdToToggle)) {
            setFavoriteMachines(favoriteMachines.filter((id: string) => id !== machineIdToToggle));
        } else {
            setFavoriteMachines([machineIdToToggle, ...favoriteMachines]);
        }
    }, [favoriteMachines, setFavoriteMachines]);

    const MachinePreviewModalWrapper = React.useCallback(({ onClose }: { onClose: () => void }) => {
        return (
            <MachinePreviewModal
                machines={machines}
                favoriteMachineIds={favoriteMachines}
                selectedMachineId={previewMachineId}
                onSelect={setPreviewMachineId}
                onToggleFavorite={toggleFavoriteMachineId}
                onClose={onClose}
            />
        );
    }, [favoriteMachines, machines, previewMachineId, toggleFavoriteMachineId]);

    const showMachinePreviewPicker = React.useCallback(() => {
        if (Platform.OS !== 'web') {
            const params = previewMachineId ? { selectedId: previewMachineId } : {};
            router.push({ pathname: '/new/pick/preview-machine', params } as any);
            return;
        }
        Modal.show({
            component: MachinePreviewModalWrapper,
            props: {},
            chrome: {
                kind: 'card',
                title: t('profiles.previewMachine.title'),
                layout: 'fill',
                dimensions: { width: 560, maxHeightRatio: 0.85, size: 'md' as const },
            },
        });
    }, [MachinePreviewModalWrapper, previewMachineId, router]);

    const profileDocs = React.useMemo(() => {
        if (!profile.isBuiltIn) return null;
        return getBuiltInProfileDocumentation(profile.id);
    }, [profile.id, profile.isBuiltIn]);

    const [environmentVariables, setEnvironmentVariables] = React.useState<Array<{ name: string; value: string; isSecret?: boolean }>>(
        profile.environmentVariables || [],
    );

    const [name, setName] = React.useState(profile.name || '');
    const sessionDefaultPermissionModeByTargetKey = useSetting('sessionDefaultPermissionModeByTargetKey');

    const [defaultPermissionModesByTargetKey, setDefaultPermissionModesByTargetKey] = React.useState<Record<string, PermissionMode | null>>(() => {
        const explicitByTargetKey = (profile.defaultPermissionModeByTargetKey as Record<string, PermissionMode | undefined>) ?? {};
        const out: Record<string, PermissionMode | null> = {};

        for (const entry of resolvedBackendEntries) {
            const permissionAgentId = getPermissionAgentIdForEntry(entry);
            const explicit = readProfileTargetKeyValueForEntry(explicitByTargetKey, entry);
            out[entry.targetKey] = explicit ? normalizePermissionModeForAgentType(explicit, permissionAgentId) : null;
        }

        const hasAnyExplicit = resolvedBackendEntries.some((entry) => Boolean(out[entry.targetKey]));
        if (hasAnyExplicit) return out;

        const legacyRaw = profile.defaultPermissionMode as PermissionMode | undefined;
        const legacy = legacyRaw ? normalizeProfileDefaultPermissionMode(legacyRaw) : undefined;
        if (!legacy) return out;

        for (const entry of resolvedBackendEntries) {
            const isCompat = isProfileCompatibleWithResolvedBackendEntry(profile, entry);
            if (!isCompat) continue;
            out[entry.targetKey] = normalizePermissionModeForAgentType(legacy, getPermissionAgentIdForEntry(entry));
        }

        return out;
    });

    const [compatibilityByTargetKeyState, setCompatibilityByTargetKeyState] = React.useState<Record<string, boolean>>(() => {
        const out: Record<string, boolean> = {};
        for (const entry of resolvedBackendEntries) {
            out[entry.targetKey] = isProfileCompatibleWithResolvedBackendEntry(profile, entry);
        }
        if (resolvedBackendEntries.length > 0 && resolvedBackendEntries.every((entry) => out[entry.targetKey] !== true)) {
            out[resolvedBackendEntries[0]!.targetKey] = true;
        }
        return out;
    });

    React.useEffect(() => {
        setCompatibilityByTargetKeyState((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const entry of resolvedBackendEntries) {
                if (typeof next[entry.targetKey] !== 'boolean') {
                    next[entry.targetKey] = profile.isBuiltIn ? false : entry.family === 'builtInAgent';
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [profile.isBuiltIn, resolvedBackendEntries]);

    /**
     * Requirements live in the env-var editor UI, but are persisted in `profile.envVarRequirements`
     * (derived) and `secretBindingsByProfileId` (per-profile default saved secret choice).
     *
     * Attachment model:
     * - When a row uses `${SOURCE_VAR}`, requirements attach to `SOURCE_VAR`
     * - Otherwise, requirements attach to the env var name itself (e.g. `OPENAI_API_KEY`)
     */
    const [sourceRequirementsByName, setSourceRequirementsByName] = React.useState<Record<string, { required: boolean; useSecretVault: boolean }>>(() => {
        const map: Record<string, { required: boolean; useSecretVault: boolean }> = {};
        for (const req of profile.envVarRequirements ?? []) {
            if (!req || typeof (req as any).name !== 'string') continue;
            const name = String((req as any).name).trim().toUpperCase();
            if (!name) continue;
            const kind = ((req as any).kind ?? 'secret') as 'secret' | 'config';
            map[name] = {
                required: Boolean((req as any).required),
                useSecretVault: kind === 'secret',
            };
        }
        return map;
    });
    const [secretBindingsDraft, setSecretBindingsDraft] = React.useState<Record<string, string>>(() => ({
        ...(secretBindingsByProfileId[profile.id] ?? {}),
    }));

    const usedRequirementVarNames = React.useMemo(() => {
        const set = new Set<string>();
        for (const v of environmentVariables) {
            const tpl = parseEnvVarTemplate(v.value);
            const name = (tpl?.sourceVar ? tpl.sourceVar : v.name).trim().toUpperCase();
            if (name) set.add(name);
        }
        return set;
    }, [environmentVariables]);

    // Prune requirements that no longer correspond to any referenced requirement var name.
    React.useEffect(() => {
        setSourceRequirementsByName((prev) => {
            let changed = false;
            const next: Record<string, { required: boolean; useSecretVault: boolean }> = {};
            for (const [name, state] of Object.entries(prev)) {
                if (usedRequirementVarNames.has(name)) {
                    next[name] = state;
                } else {
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [usedRequirementVarNames]);

    // Prune draft default secret bindings when the requirement var name is no longer used or no longer uses the vault.
    React.useEffect(() => {
        setSecretBindingsDraft((existing) => {
            let changed = false;
            const nextBindings: Record<string, string> = {};
            for (const [envVarName, secretId] of Object.entries(existing)) {
                const req = sourceRequirementsByName[envVarName];
                const keep = usedRequirementVarNames.has(envVarName) && Boolean(req?.useSecretVault);
                if (keep) {
                    nextBindings[envVarName] = secretId;
                } else {
                    changed = true;
                }
            }
            return changed ? nextBindings : existing;
        });
    }, [sourceRequirementsByName, usedRequirementVarNames]);

    const derivedEnvVarRequirements = React.useMemo<NonNullable<AIBackendProfile['envVarRequirements']>>(() => {
        const out = Object.entries(sourceRequirementsByName)
            .filter(([name]) => usedRequirementVarNames.has(name))
            .map(([name, state]) => ({
                name,
                kind: state.useSecretVault ? 'secret' as const : 'config' as const,
                required: Boolean(state.required),
            }));
        out.sort((a, b) => a.name.localeCompare(b.name));
        return out;
    }, [sourceRequirementsByName, usedRequirementVarNames]);

    const getDefaultSecretNameForSourceVar = React.useCallback((sourceVarName: string): string | null => {
        const id = secretBindingsDraft[sourceVarName] ?? null;
        if (!id) return null;
        return secrets.find((s: SavedSecret) => s.id === id)?.name ?? null;
    }, [secretBindingsDraft, secrets]);

    const openDefaultSecretModalForSourceVar = React.useCallback((sourceVarName: string) => {
        const normalized = sourceVarName.trim().toUpperCase();
        if (!normalized) return;

        // Use derived requirements so the modal reflects the current editor state.
        const previewProfile: AIBackendProfile = {
            ...profile,
            name,
            envVarRequirements: derivedEnvVarRequirements,
        };

        const defaultSecretId = secretBindingsDraft[normalized] ?? null;

        const setDefaultSecretId = (id: string | null) => {
            setSecretBindingsDraft((existing) => {
                const nextBindings = { ...existing };
                if (!id) {
                    delete nextBindings[normalized];
                } else {
                    nextBindings[normalized] = id;
                }
                return nextBindings;
            });
        };

        const handleResolve = (result: SecretRequirementModalResult) => {
            if (result.action !== 'selectSaved') return;
            setDefaultSecretId(result.secretId);
        };

        Modal.show({
            component: SecretRequirementModal,
            props: {
                profile: previewProfile,
                secretEnvVarName: normalized,
                machineId: null,
                secrets,
                defaultSecretId,
                selectedSavedSecretId: defaultSecretId,
                onSetDefaultSecretId: setDefaultSecretId,
                variant: 'defaultForProfile',
                titleOverride: t('secrets.defineDefaultForProfileTitle'),
                onChangeSecrets: setSecrets,
                allowSessionOnly: false,
                onResolve: handleResolve,
            },
            onRequestClose: () => handleResolve({ action: 'cancel' } as SecretRequirementModalResult),
            closeOnBackdrop: true,
        });
    }, [derivedEnvVarRequirements, name, profile, secretBindingsDraft, secrets, setSecrets]);

    const updateSourceRequirement = React.useCallback((
        sourceVarName: string,
        next: { required: boolean; useSecretVault: boolean } | null
    ) => {
        const normalized = sourceVarName.trim().toUpperCase();
        if (!normalized) return;

        setSourceRequirementsByName((prev) => {
            const out = { ...prev };
            if (next === null) {
                delete out[normalized];
            } else {
                out[normalized] = { required: Boolean(next.required), useSecretVault: Boolean(next.useSecretVault) };
            }
            return out;
        });

        // If the vault is disabled (or requirement removed), drop any default secret binding immediately.
        if (next === null || next.useSecretVault !== true) {
            setSecretBindingsDraft((existing) => {
                if (!(normalized in existing)) return existing;
                const nextBindings = { ...existing };
                delete nextBindings[normalized];
                return nextBindings;
            });
        }
    }, []);

    const [openPermissionProvider, setOpenPermissionProvider] = React.useState<null | string>(null);

    const setDefaultPermissionModeForTarget = React.useCallback((targetKey: string, next: PermissionMode | null) => {
        setDefaultPermissionModesByTargetKey((prev) => {
            if (prev[targetKey] === next) return prev;
            return { ...prev, [targetKey]: next };
        });
    }, []);

    const accountDefaultPermissionModes = React.useMemo(() => {
        const out: Partial<Record<AgentId, PermissionMode>> = {};
        for (const agentId of enabledAgentIds) {
            const targetKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId });
            const raw = (sessionDefaultPermissionModeByTargetKey as any)?.[targetKey] as PermissionMode | undefined;
            out[agentId] = normalizePermissionModeForAgentType((raw ?? 'default') as PermissionMode, agentId);
        }
        return out;
    }, [enabledAgentIds, sessionDefaultPermissionModeByTargetKey]);

    const getPermissionIconNameForAgent = React.useCallback((agent: AgentId, mode: PermissionMode) => {
        return getPermissionModeOptionsForAgentType(agent).find((opt) => opt.value === mode)?.icon ?? 'shield-outline';
    }, []);

    const initialSnapshotRef = React.useRef<string | null>(null);
        if (initialSnapshotRef.current === null) {
        initialSnapshotRef.current = JSON.stringify({
            name,
            environmentVariables,
            defaultPermissionModesByTargetKey,
            compatibilityByTargetKeyState,
            derivedEnvVarRequirements,
            // Bindings are settings-level but edited here; include for dirty tracking.
            secretBindings: secretBindingsDraft,
        });
    }

    const isDirty = React.useMemo(() => {
        const currentSnapshot = JSON.stringify({
            name,
            environmentVariables,
            defaultPermissionModesByTargetKey,
            compatibilityByTargetKeyState,
            derivedEnvVarRequirements,
            secretBindings: secretBindingsDraft,
        });
        return currentSnapshot !== initialSnapshotRef.current;
    }, [
        compatibilityByTargetKeyState,
        defaultPermissionModesByTargetKey,
        environmentVariables,
        name,
        derivedEnvVarRequirements,
        secretBindingsDraft,
    ]);

    React.useEffect(() => {
        onDirtyChange?.(isDirty);
    }, [isDirty, onDirtyChange]);

    const toggleCompatibility = React.useCallback((targetKey: string) => {
        setCompatibilityByTargetKeyState((prev) => {
            const next = { ...prev, [targetKey]: !prev[targetKey] };
            const enabledCount = resolvedBackendEntries.filter((entry) => next[entry.targetKey] === true).length;
            if (enabledCount === 0) {
                Modal.alert(t('common.error'), t('profiles.aiBackend.selectAtLeastOneError'));
                return prev;
            }
            return next;
        });
    }, [resolvedBackendEntries]);

    const openSetupGuide = React.useCallback(async () => {
        const url = profileDocs?.setupGuideUrl;
        if (!url) return;
        try {
            if (Platform.OS === 'web') {
                window.open(url, '_blank');
            } else {
                await Linking.openURL(url);
            }
        } catch (error) {
            console.error('Failed to open URL:', error);
        }
    }, [profileDocs?.setupGuideUrl]);

    const handleSave = React.useCallback((): boolean => {
        if (!name.trim()) {
            Modal.alert(t('common.error'), t('profiles.nameRequired'));
            return false;
        }

        const { defaultPermissionModeClaude, defaultPermissionModeCodex, ...profileBase } = profile as any;
        const defaultPermissionModeByTargetKey = stripLegacyProviderSentinelTargetKeys(
            stripUndefinedRecordValues(
                (profileBase.defaultPermissionModeByTargetKey as Record<string, PermissionMode | undefined>) ?? {},
            ),
            resolvedBackendEntries,
        );
        for (const entry of resolvedBackendEntries) {
            const mode = defaultPermissionModesByTargetKey[entry.targetKey] as PermissionMode | null | undefined;
            if (mode) {
                defaultPermissionModeByTargetKey[entry.targetKey] = mode;
            } else {
                delete defaultPermissionModeByTargetKey[entry.targetKey];
            }
        }
        const compatibilityByTargetKey = stripLegacyProviderSentinelTargetKeys(
            stripUndefinedRecordValues(
                (profileBase.compatibilityByTargetKey as Record<string, boolean | undefined>) ?? {},
            ),
            resolvedBackendEntries,
        );
        for (const entry of resolvedBackendEntries) {
            compatibilityByTargetKey[entry.targetKey] = compatibilityByTargetKeyState[entry.targetKey] === true;
        }

        return onSave({
            ...profileBase,
            name: name.trim(),
            environmentVariables,
            envVarRequirements: derivedEnvVarRequirements,
            // Prefer provider-specific defaults; clear legacy field on save.
            defaultPermissionMode: undefined,
            defaultPermissionModeByTargetKey,
            defaultPermissionModeByAgent: {},
            compatibilityByTargetKey,
            compatibility: {},
            updatedAt: Date.now(),
        }, secretBindingsDraft);
    }, [
        compatibilityByTargetKeyState,
        defaultPermissionModesByTargetKey,
        derivedEnvVarRequirements,
        environmentVariables,
        resolvedBackendEntries,
        name,
        onSave,
        profile,
        secretBindingsDraft,
    ]);

    React.useEffect(() => {
        if (!saveRef) {
            return;
        }
        saveRef.current = handleSave;
        return () => {
            saveRef.current = null;
        };
    }, [handleSave, saveRef]);

    return (
        <ItemList ref={popoverBoundaryRef} style={containerStyle} keyboardShouldPersistTaps="handled">
            <ItemGroup title={t('profiles.profileName')}>
                <React.Fragment>
                    <View style={styles.inputContainer}>
                        <TextInput
                            style={styles.textInput}
                            placeholder={t('profiles.enterName')}
                            placeholderTextColor={theme.colors.input.placeholder}
                            value={name}
                            onChangeText={setName}
                        />
                    </View>
                </React.Fragment>
            </ItemGroup>

            {profile.isBuiltIn && profileDocs?.setupGuideUrl && (
                <ItemGroup title={t('profiles.setupInstructions.title')} footer={profileDocs.description}>
                    <Item
                        title={t('profiles.setupInstructions.viewCloudGuide')}
                        icon={<Icon name="book" size={29} color={theme.colors.button.secondary.tint} />}
                        onPress={() => void openSetupGuide()}
                    />
                </ItemGroup>
            )}

            <ItemGroup title={t('profiles.aiBackend.title')}>
                {resolvedBackendEntries.map((entry, index) => {
                    const core = getAgentCore(entry.iconAgentId);
                    const enabled = compatibilityByTargetKeyState[entry.targetKey] === true;
                    return (
                        <Item
                            key={entry.targetKey}
                            title={entry.title}
                            subtitle={entry.subtitle ?? t(core.subtitleKey)}
                            leftElement={<AgentIcon agentId={entry.iconAgentId} size={24} color={theme.colors.text.secondary} />}
                            rightElement={<Switch value={enabled} onValueChange={() => toggleCompatibility(entry.targetKey)} />}
                            showChevron={false}
                            onPress={() => toggleCompatibility(entry.targetKey)}
                            showDivider={index < resolvedBackendEntries.length - 1}
                        />
                    );
                })}
            </ItemGroup>
            <ItemGroup
                title={t('profiles.defaultPermissions.title')}
                footer={t('profiles.defaultPermissions.footer')}
            >
                {resolvedBackendEntries
                    .filter((entry) => compatibilityByTargetKeyState[entry.targetKey] === true)
                    .map((entry, index, items) => {
                        const permissionAgentId = getPermissionAgentIdForEntry(entry);
                        const override = defaultPermissionModesByTargetKey[entry.targetKey] as PermissionMode | null | undefined;
                        const accountTargetRaw = (sessionDefaultPermissionModeByTargetKey as any)?.[entry.targetKey] as PermissionMode | undefined;
                        const accountDefault = normalizePermissionModeForAgentType(
                            (accountTargetRaw ?? (accountDefaultPermissionModes as any)?.[permissionAgentId] ?? 'default') as PermissionMode,
                            permissionAgentId,
                        );
                        const effectiveMode = (override ?? accountDefault) as PermissionMode;
                        const showDivider = index < items.length - 1;

                        return (
                            <DropdownMenu
                                key={entry.targetKey}
                                open={openPermissionProvider === entry.targetKey}
                                onOpenChange={(next) => setOpenPermissionProvider(next ? entry.targetKey : null)}
                                popoverBoundaryRef={popoverBoundaryRef}
                                variant="selectable"
                                search={false}
                                showCategoryTitles={false}
                                matchTriggerWidth={true}
                                connectToTrigger={true}
                                rowKind="item"
                                selectedId={override ?? '__account__'}
                                trigger={({ open, toggle }) => (
                                    <Item
                                        selected={false}
                                        title={entry.title}
                                        subtitle={override
                                            ? getPermissionModeLabelForAgentType(permissionAgentId, override)
                                            : t('profiles.defaultPermissions.accountDefaultSubtitle', { label: getPermissionModeLabelForAgentType(permissionAgentId, accountDefault) })
                                        }
                                        icon={<AgentIcon agentId={entry.iconAgentId} size={29} color={theme.colors.text.secondary} />}
                                        rightElement={(
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                                <Icon
                                                    name={getPermissionIconNameForAgent(permissionAgentId, effectiveMode) as any}
                                                    size={20}
                                                    color={theme.colors.text.secondary}
                                                />
                                                <Icon
                                                    name={open ? 'caret-up' : 'caret-down'}
                                                    size={20}
                                                    color={theme.colors.text.secondary}
                                                />
                                            </View>
                                        )}
                                        showChevron={false}
                                        onPress={toggle}
                                        showDivider={showDivider}
                                    />
                                )}
                                items={[
                                    {
                                        id: '__account__',
                                        title: t('profiles.defaultPermissions.useAccountDefault'),
                                        subtitle: t('profiles.defaultPermissions.currently', { label: getPermissionModeLabelForAgentType(permissionAgentId, accountDefault) }),
                                        icon: (
                                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                                <Icon name="sliders-horizontal" size={20} color={theme.colors.text.secondary} />
                                            </View>
                                        ),
                                    },
                                    ...getPermissionModeOptionsForAgentType(permissionAgentId).map((opt) => ({
                                        id: opt.value,
                                        title: opt.label,
                                        subtitle: opt.description,
                                        icon: (
                                            <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                                <Icon name={opt.icon as any} size={20} color={theme.colors.text.secondary} />
                                            </View>
                                        ),
                                    })),
                                ]}
                                onSelect={(id) => {
                                    if (id === '__account__') {
                                        setDefaultPermissionModeForTarget(entry.targetKey, null);
                                    } else {
                                        setDefaultPermissionModeForTarget(entry.targetKey, id as any);
                                    }
                                    setOpenPermissionProvider(null);
                                }}
                            />
                        );
                    })}
            </ItemGroup>

            {!routeMachine && (
                <ItemGroup title={t('profiles.previewMachine.title')}>
                    <Item
                        title={t('profiles.previewMachine.itemTitle')}
                        subtitle={resolvedMachine ? t('profiles.previewMachine.resolveSubtitle') : t('profiles.previewMachine.selectSubtitle')}
                        detail={resolvedMachine ? (resolvedMachine.metadata?.displayName || resolvedMachine.metadata?.host || resolvedMachine.id) : undefined}
                        detailStyle={resolvedMachine
                            ? { color: isMachineOnline(resolvedMachine) ? theme.colors.status.connected : theme.colors.status.disconnected }
                            : undefined}
                        icon={<Icon name="desktop" size={29} color={theme.colors.button.secondary.tint} />}
                        onPress={showMachinePreviewPicker}
                    />
                </ItemGroup>
            )}

            <EnvironmentVariablesList
                environmentVariables={environmentVariables}
                machineId={resolvedMachineId}
                machineName={resolvedMachine ? (resolvedMachine.metadata?.displayName || resolvedMachine.metadata?.host || resolvedMachine.id) : null}
                profileDocs={profileDocs}
                onChange={setEnvironmentVariables}
                sourceRequirementsByName={sourceRequirementsByName}
                onUpdateSourceRequirement={updateSourceRequirement}
                getDefaultSecretNameForSourceVar={getDefaultSecretNameForSourceVar}
                onPickDefaultSecretForSourceVar={openDefaultSecretModalForSourceVar}
            />

            <View style={{ paddingHorizontal: Platform.select({ ios: 16, default: 12 }), paddingTop: 12 }}>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                    <View style={{ flex: 1 }}>
                        <Pressable
                            onPress={onCancel}
                            style={({ pressed }) => ({
                                backgroundColor: theme.colors.surface.base,
                                borderRadius: 10,
                                paddingVertical: 12,
                                alignItems: 'center',
                                opacity: pressed ? 0.85 : 1,
                            })}
                        >
                            <Text style={{ color: theme.colors.text.primary, ...Typography.default('semiBold') }}>
                                {t('common.cancel')}
                            </Text>
                        </Pressable>
                    </View>
                    <View style={{ flex: 1 }}>
                        <Pressable
                            onPress={handleSave}
                            style={({ pressed }) => ({
                                backgroundColor: theme.colors.button.primary.background,
                                borderRadius: 10,
                                paddingVertical: 12,
                                alignItems: 'center',
                                opacity: pressed ? 0.85 : 1,
                            })}
                        >
                            <Text style={{ color: theme.colors.button.primary.tint, ...Typography.default('semiBold') }}>
                                {profile.isBuiltIn ? t('common.saveAs') : t('common.save')}
                            </Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </ItemList>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    inputContainer: {
        paddingHorizontal: 16,
        paddingVertical: 12,
    },
    selectorContainer: {
        paddingHorizontal: 12,
        paddingBottom: 4,
    },
    requirementsHeader: {
        width: '100%',
        maxWidth: layout.maxWidth,
        alignSelf: 'center',
        paddingTop: Platform.select({ ios: 26, default: 20 }),
        paddingBottom: Platform.select({ ios: 8, default: 8 }),
        paddingHorizontal: Platform.select({ ios: 32, default: 24 }),
    },
    requirementsTitle: {
        ...Typography.default('regular'),
        color: theme.colors.text.secondary,
        fontSize: Platform.select({ ios: 13, default: 14 }),
        lineHeight: Platform.select({ ios: 18, default: 20 }),
        letterSpacing: Platform.select({ ios: -0.08, default: 0.1 }),
        textTransform: 'uppercase',
        fontWeight: Platform.select({ ios: 'normal', default: '500' }),
    },
    requirementsSubtitle: {
        ...Typography.default('regular'),
        color: theme.colors.text.secondary,
        fontSize: Platform.select({ ios: 13, default: 14 }),
        lineHeight: Platform.select({ ios: 18, default: 20 }),
        letterSpacing: Platform.select({ ios: -0.08, default: 0 }),
        marginTop: Platform.select({ ios: 6, default: 8 }),
    },
    requirementsTilesContainer: {
        width: '100%',
        maxWidth: layout.maxWidth,
        alignSelf: 'center',
        paddingHorizontal: Platform.select({ ios: 16, default: 12 }),
        paddingBottom: 8,
    },
    fieldLabel: {
        ...Typography.default('semiBold'),
        fontSize: 13,
        color: theme.colors.text.secondary,
        marginBottom: 4,
    },
    textInput: {
        ...Typography.default('regular'),
        backgroundColor: theme.colors.input.background,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: Platform.select({ ios: 10, default: 12 }),
        fontSize: Platform.select({ ios: 17, default: 16 }),
        lineHeight: Platform.select({ ios: 22, default: 24 }),
        letterSpacing: Platform.select({ ios: -0.41, default: 0.15 }),
        color: theme.colors.input.text,
        ...(Platform.select({
            web: {
                outline: 'none',
                outlineStyle: 'none',
                outlineWidth: 0,
                outlineColor: 'transparent',
                boxShadow: 'none',
                WebkitBoxShadow: 'none',
                WebkitAppearance: 'none',
            },
            default: {},
        }) as object),
    },
    multilineInput: {
        ...Typography.default('regular'),
        backgroundColor: theme.colors.input.background,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 12,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.input.text,
        fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
        minHeight: 120,
        ...(Platform.select({
            web: {
                outline: 'none',
                outlineStyle: 'none',
                outlineWidth: 0,
                outlineColor: 'transparent',
                boxShadow: 'none',
                WebkitBoxShadow: 'none',
                WebkitAppearance: 'none',
            },
            default: {},
        }) as object),
    },
}));
