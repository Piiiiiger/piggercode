import * as React from 'react';
import { Platform, View } from 'react-native';
import { useNavigation, useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    buildConnectedServiceCredentialRecord,
    readConnectedServiceEndpointUrl,
    THIRD_PARTY_CONNECTED_SERVICE_ID,
    type ConnectedServiceCredentialRevisionV1,
    type ConnectedServiceEndpointV1,
} from '@piggercode/protocol';

import { useAuth } from '@/auth/context/AuthContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { SETTINGS_TEXT_INPUT_METRICS } from '@/components/ui/forms/settingsTextInputMetrics';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text, TextInput } from '@/components/ui/text/Text';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import {
    resolveConnectedServiceProfileLabel,
    setConnectedServiceProfileLabelInRecord,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import { readConnectedServiceCredentialForAccount } from '@/sync/domains/connectedServices/readConnectedServiceCredentialForAccount';
import { storeConnectedServiceCredentialForAccount } from '@/sync/domains/connectedServices/storeConnectedServiceCredentialForAccount';
import { THIRD_PARTY_ACCOUNT_PRESETS } from '@/sync/domains/connectedServices/thirdPartyAccountPresets';
import { useProfile, useSettings } from '@/sync/store/hooks';
import { useApplySettings } from '@/sync/store/settingsWriters';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    refreshConnectedServiceProfileAfterSupersededMutation,
    resolveConnectedServiceSettingsErrorMessage,
} from '../errors/connectedServiceSettingsErrors';
import { resolveNextConnectedServiceProfileId } from '../model/resolveNextConnectedServiceProfileId';
import { useDisconnectConnectedServiceProfile } from '../profile/useDisconnectConnectedServiceProfile';
import { runConnectedServiceCredentialStoredEffects } from '../runConnectedServiceCredentialStoredEffects';

const SERVICE_ID = THIRD_PARTY_CONNECTED_SERVICE_ID;
const OTHER_PROVIDER = 'other';

const EMPTY_FIELDS = { name: '', baseUrl: '', key: '', model: '', smallModel: '', contextWindowTokens: '' };
type Fields = Readonly<typeof EMPTY_FIELDS>;
type FieldName = keyof Fields;
type Problems = Readonly<Partial<Record<FieldName, string>>>;

/** The account as it stood when the form was opened. */
type StoredAccount = Readonly<{
    token: string;
    endpoint: ConnectedServiceEndpointV1;
    credentialRevision: ConnectedServiceCredentialRevisionV1 | null;
}>;

function fieldsOfEndpoint(endpoint: ConnectedServiceEndpointV1): Omit<Fields, 'name' | 'key'> {
    return {
        baseUrl: endpoint.baseUrl,
        model: endpoint.model,
        smallModel: endpoint.smallModel ?? '',
        contextWindowTokens: endpoint.contextWindowTokens?.toString() ?? '',
    };
}

function readFields(fields: Fields, stored: StoredAccount | null):
    | Readonly<{ ok: true; token: string; endpoint: ConnectedServiceEndpointV1 }>
    | Readonly<{ ok: false; problems: Problems }> {
    const address = readConnectedServiceEndpointUrl(fields.baseUrl);
    const token = fields.key.trim() || stored?.token || '';
    const model = fields.model.trim();
    const smallModel = fields.smallModel.trim();
    const context = fields.contextWindowTokens.trim();
    const contextIsUsable = !context || (/^\d+$/u.test(context) && Number(context) > 0 && Number.isSafeInteger(Number(context)));
    if (address.ok && token && model && contextIsUsable) {
        return {
            ok: true,
            token,
            endpoint: {
                baseUrl: address.url,
                model,
                ...(smallModel ? { smallModel } : {}),
                ...(context ? { contextWindowTokens: Number(context) } : {}),
            },
        };
    }
    return {
        ok: false,
        problems: {
            ...(address.ok ? {} : {
                baseUrl: address.problem === 'https_required'
                    ? t('connectedServices.thirdParty.addressNeedsHttps')
                    : t('connectedServices.thirdParty.addressInvalid'),
            }),
            ...(token ? {} : { key: t('connectedServices.thirdParty.keyMissing') }),
            ...(model ? {} : { model: t('connectedServices.thirdParty.modelMissing') }),
            ...(contextIsUsable ? {} : { contextWindowTokens: t('connectedServices.thirdParty.contextInvalid') }),
        },
    };
}

function isSameAccount(stored: StoredAccount, token: string, endpoint: ConnectedServiceEndpointV1): boolean {
    return stored.token === token
        && JSON.stringify(fieldsOfEndpoint(stored.endpoint)) === JSON.stringify(fieldsOfEndpoint(endpoint));
}

/**
 * Adds or changes an account at a service of the user's choice that speaks Anthropic's protocol. The address stays
 * with the account for good, because its key belongs there: another address is another account.
 */
export const ThirdPartyAccountForm = React.memo(function ThirdPartyAccountForm(props: Readonly<{ profileId: string | null }>) {
    const { profileId } = props;
    const { theme } = useUnistyles();
    const router = useRouter();
    const navigation = useNavigation();
    const { credentials } = useAuth();
    const profile = useProfile();
    const settings = useSettings();
    const applySettings = useApplySettings();
    const disconnectProfile = useDisconnectConnectedServiceProfile();
    const savedName = (profileId && resolveConnectedServiceProfileLabel({
        labelsByKey: settings.connectedServicesProfileLabelByKey,
        serviceId: SERVICE_ID,
        profileId,
    })) || '';
    const [fields, setFields] = React.useState<Fields>({ ...EMPTY_FIELDS, name: savedName });
    const [problems, setProblems] = React.useState<Problems>({});
    const [stored, setStored] = React.useState<StoredAccount | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [saving, setSaving] = React.useState(false);
    const [providerId, setProviderId] = React.useState<string>(OTHER_PROVIDER);
    const [providersOpen, setProvidersOpen] = React.useState(false);

    React.useLayoutEffect(() => {
        navigation?.setOptions({ headerTitle: profileId ? savedName || profileId : t('connectedServices.thirdParty.addTitle') });
    }, [navigation, profileId, savedName]);

    React.useEffect(() => {
        if (!profileId || !credentials) return undefined;
        let active = true;
        fireAndForget((async () => {
            try {
                const { mode } = await fetchAccountEncryptionMode(credentials);
                const read = await readConnectedServiceCredentialForAccount(credentials, { serviceId: SERVICE_ID, profileId }, mode);
                if (!active) return;
                const token = read?.record.token;
                if (!token?.endpoint) {
                    setFailure(t('connectedServices.thirdParty.unreadable'));
                    return;
                }
                const { endpoint } = token;
                setStored({ token: token.token, endpoint, credentialRevision: read?.credentialRevision ?? null });
                setFields((current) => ({ ...current, ...fieldsOfEndpoint(endpoint) }));
            } catch (error) {
                if (active) setFailure(resolveConnectedServiceSettingsErrorMessage(error));
            }
        })(), { tag: 'ThirdPartyAccountForm.read' });
        return () => {
            active = false;
        };
    }, [credentials, profileId]);

    const providers = React.useMemo(() => [
        ...THIRD_PARTY_ACCOUNT_PRESETS.map((preset) => ({
            id: preset.id,
            title: t(`connectedServices.thirdParty.providers.${preset.id}`),
            subtitle: new URL(preset.baseUrl).host,
        })),
        { id: OTHER_PROVIDER, title: t('connectedServices.thirdParty.providers.other') },
    ], []);

    const chooseProvider = React.useCallback((id: string) => {
        const preset = THIRD_PARTY_ACCOUNT_PRESETS.find((candidate) => candidate.id === id);
        setProviderId(id);
        setProblems({});
        setFields((current) => ({
            ...EMPTY_FIELDS,
            key: current.key,
            ...(preset ? { ...fieldsOfEndpoint(preset), name: t(`connectedServices.thirdParty.providers.${preset.id}`) } : {}),
        }));
    }, []);

    const save = async () => {
        if (!credentials || saving) return;
        const read = readFields(fields, stored);
        if (!read.ok) {
            setProblems(read.problems);
            return;
        }
        setSaving(true);
        setFailure(null);
        try {
            const taken = profile.connectedServicesV2.find((service) => service.serviceId === SERVICE_ID)?.profiles ?? [];
            const id = profileId ?? resolveNextConnectedServiceProfileId(taken.map((entry) => entry.profileId));
            const binding = { serviceId: SERVICE_ID, profileId: id } as const;
            // A new name alone is no change to the account: sessions running on it need not take it up again.
            if (!stored || !isSameAccount(stored, read.token, read.endpoint)) {
                await storeConnectedServiceCredentialForAccount(credentials, {
                    ...binding,
                    record: buildConnectedServiceCredentialRecord({
                        now: Date.now(),
                        ...binding,
                        kind: 'token',
                        token: { token: read.token, providerAccountId: null, providerEmail: null, endpoint: read.endpoint },
                    }),
                }, { expectedCredentialRevision: stored?.credentialRevision ?? null });
                fireAndForget(runConnectedServiceCredentialStoredEffects(binding), { tag: 'ThirdPartyAccountForm.stored' });
            }
            const name = fields.name.trim();
            if (name !== savedName) {
                applySettings({
                    connectedServicesProfileLabelByKey: setConnectedServiceProfileLabelInRecord({
                        labelsByKey: settings.connectedServicesProfileLabelByKey,
                        ...binding,
                        label: name,
                    }),
                });
            }
            router.back();
        } catch (error) {
            setFailure(resolveConnectedServiceSettingsErrorMessage(error));
            fireAndForget(refreshConnectedServiceProfileAfterSupersededMutation(error, () => sync.refreshProfile()), {
                tag: 'ThirdPartyAccountForm.superseded',
            });
        } finally {
            setSaving(false);
        }
    };

    const remove = async () => {
        if (profileId && await disconnectProfile({ serviceId: SERVICE_ID, profileId })) router.back();
    };

    const field = (name: FieldName, label: string, hint: string | null, input: React.ComponentProps<typeof TextInput> = {}) => {
        const problem = problems[name];
        return (
            <FieldItem
                label={label}
                supportingText={problem
                    ? <Text testID={`third-party-account:${name}:problem`} accessibilityLiveRegion="polite" style={stylesheet.problem}>{problem}</Text>
                    : hint}
            >
                <TextInput
                    testID={`third-party-account:${name}`}
                    style={[stylesheet.input, input.editable === false && stylesheet.inputFixed]}
                    value={fields[name]}
                    onChangeText={(text) => {
                        setFields((current) => ({ ...current, [name]: text }));
                        setProblems((current) => ({ ...current, [name]: undefined }));
                    }}
                    accessibilityLabel={label}
                    placeholderTextColor={theme.colors.input.placeholder}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    editable={!saving}
                    {...input}
                />
            </FieldItem>
        );
    };

    const failureText = failure
        ? <Text testID="third-party-account:failure" accessibilityLiveRegion="polite" style={stylesheet.problem}>{failure}</Text>
        : null;

    return (
        <ItemList keyboardAware keyboardShouldPersistTaps="handled">
            {profileId ? null : (
                <ItemGroup>
                    <DropdownMenu
                        open={providersOpen}
                        onOpenChange={setProvidersOpen}
                        variant="selectable"
                        search={false}
                        selectedId={providerId}
                        showCategoryTitles={false}
                        matchTriggerWidth={true}
                        connectToTrigger={true}
                        rowKind="item"
                        itemTrigger={{
                            title: t('connectedServices.thirdParty.provider'),
                            icon: <Icon name="globe" size={20} color={theme.colors.accent.blue} />,
                            showSelectedSubtitle: false,
                            itemProps: { testID: 'third-party-account:provider' },
                        }}
                        items={providers}
                        onSelect={chooseProvider}
                    />
                </ItemGroup>
            )}
            <ItemGroup
                title={t('connectedServices.serviceNames.thirdParty')}
                footer={t(profileId ? 'connectedServices.thirdParty.editFooter' : 'connectedServices.thirdParty.footer')}
            >
                {profileId && !stored ? (
                    <View style={stylesheet.form}>{failureText ?? <ActivitySpinner size={18} />}</View>
                ) : (
                    <View style={stylesheet.form}>
                        {field('name', t('connectedServices.thirdParty.name'), t('connectedServices.detail.setProfileLabelSubtitle'))}
                        {field('baseUrl', t('connectedServices.thirdParty.address'), profileId
                            ? t('connectedServices.thirdParty.addressFixed')
                            : t('connectedServices.thirdParty.addressHint'), {
                            placeholder: 'https://api.example.com/anthropic',
                            inputMode: 'url',
                            ...(profileId ? { editable: false } : {}),
                        })}
                        {field('key', t('connectedServices.detail.prompts.apiKeyTitle'), profileId
                            ? t('connectedServices.thirdParty.keyKept')
                            : null, {
                            secureTextEntry: true,
                            // Keeps a browser from offering the password it stored for signing in to PiggerCode.
                            autoComplete: 'new-password',
                        })}
                        {field('model', t('connectedServices.thirdParty.model'), t('connectedServices.thirdParty.modelHint'))}
                        {field('smallModel', t('connectedServices.thirdParty.smallModel'), t('connectedServices.thirdParty.smallModelHint'))}
                        {field('contextWindowTokens', t('connectedServices.thirdParty.context'), t('connectedServices.thirdParty.contextHint'), {
                            inputMode: 'numeric',
                        })}
                        {failureText}
                        <RoundButton
                            testID="third-party-account:save"
                            title={t('common.save')}
                            disabled={!credentials || saving}
                            loading={saving}
                            onPress={() => void save()}
                        />
                    </View>
                )}
            </ItemGroup>
            {profileId ? (
                <ItemGroup title={t('connectedServices.profile.removeGroupTitle')}>
                    <Item
                        testID="third-party-account:remove"
                        title={t('modals.disconnect')}
                        subtitle={t('connectedServices.profile.disconnectSubtitle')}
                        icon={<Icon name="trash" size={20} color={theme.colors.state.danger.foreground} />}
                        onPress={() => void remove()}
                    />
                </ItemGroup>
            ) : null}
        </ItemList>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    form: {
        paddingHorizontal: 16,
        paddingVertical: 14,
        gap: 16,
    },
    input: {
        ...SETTINGS_TEXT_INPUT_METRICS,
        backgroundColor: theme.colors.input.background,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: Platform.select({ ios: 10, default: 12 }),
        borderWidth: 0.5,
        borderColor: theme.colors.border.default,
        color: theme.colors.text.primary,
    },
    inputFixed: {
        color: theme.colors.text.secondary,
    },
    problem: {
        fontSize: 13,
        marginTop: 5,
        color: theme.colors.state.danger.foreground,
    },
}));
