import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ConnectedServiceId } from '@piggercode/protocol';

import { resolveConnectedServiceDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { ConnectedServiceQuotaBadgesView } from '@/components/settings/connectedServices/ConnectedServiceQuotaBadgesView';
import { useConnectedServiceQuotaBadges } from '@/hooks/server/connectedServices/useConnectedServiceQuotaBadges';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { StatusPill } from '@/components/ui/selectionList/accessories/StatusPill';
import { SelectionList, resolvePopoverSelectionListHeightBehavior } from '@/components/ui/selectionList';
import type { ConnectedServicesServiceBinding } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { t } from '@/text';

import type {
    ConnectedServicesAccountGroupOptionsByServiceId,
    ConnectedServicesProfileOptionsByServiceId,
} from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { isConnectedServiceProfileOptionSelectable } from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { buildNewSessionConnectedServicesSelectionListModel } from './buildNewSessionConnectedServicesSelectionListModel';
import type { ConnectedServicesSelectionOptionAvailability } from './buildNewSessionConnectedServicesSelectionListModel';
import { Icon } from '@/components/ui/icons/Icon';

export type NewSessionConnectedServicesSelectionContentProps = Readonly<{
    supportedServiceIds: ReadonlyArray<ConnectedServiceId>;
    profileOptionsByServiceId: ConnectedServicesProfileOptionsByServiceId;
    accountGroupOptionsByServiceId?: ConnectedServicesAccountGroupOptionsByServiceId;
    bindingsByServiceId: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>;
    setBindingForService: (serviceId: string, binding: ConnectedServicesServiceBinding) => void;
    defaultProfileIdByServiceId?: Readonly<Record<string, string | undefined>>;
    resolveOptionAvailability?: (params: Readonly<{
        serviceId: string;
        optionId: string;
        binding: ConnectedServicesServiceBinding;
    }>) => ConnectedServicesSelectionOptionAvailability;
    onReconnectProfile?: (serviceId: string, profileId: string) => void;
    onOpenSettings: (serviceId: string) => void;
    requestClose?: () => void;
    maxHeight: number;
}>;

function SelectionStateIcon(props: Readonly<{ selected: boolean; variant?: 'default' | 'warning' }>) {
    const { theme } = useUnistyles();
    const color = props.variant === 'warning'
        ? theme.colors.accent.orange
        : theme.colors.accent.blue;

    return normalizeNodeForView(
        <Icon
            name={props.selected ? 'check-circle' : 'circle'}
            size={20}
            color={color}
        />,
    );
}

function SettingsActionIcon() {
    const { theme } = useUnistyles();
    return normalizeNodeForView(
        <Icon name="sliders-horizontal" size={20} color={theme.colors.text.tertiary} />,
    );
}

export function NewSessionConnectedServicesSelectionContent(props: NewSessionConnectedServicesSelectionContentProps) {
    const styles = stylesheet;
    const [bindingsByServiceId, setBindingsByServiceId] = React.useState(props.bindingsByServiceId);

    React.useEffect(() => {
        setBindingsByServiceId(props.bindingsByServiceId);
    }, [props.bindingsByServiceId]);

    const requestedProfiles = React.useMemo(() => {
        const next: Array<{ serviceId: string; profileId: string; credentialHealthStatus?: unknown }> = [];
        for (const serviceId of props.supportedServiceIds) {
            const options = props.profileOptionsByServiceId[serviceId] ?? [];
            for (const option of options) {
                if (!isConnectedServiceProfileOptionSelectable(option)) continue;
                const profileId = option.profileId.trim();
                if (!profileId) continue;
                next.push({ serviceId, profileId, credentialHealthStatus: option.status });
            }
        }
        return next;
    }, [props.profileOptionsByServiceId, props.supportedServiceIds]);

    const quotaBadgesByKey = useConnectedServiceQuotaBadges(requestedProfiles);

    // The row handlers are behaviour, not data: they are held in a ref and called through stable wrappers instead of
    // being inputs of the list. Otherwise every new handler would build all rows again, with their icons, quota badges
    // and reauth pill. A replaced handler is picked up at the next activation.
    const handlersRef = React.useRef({
        setBindingForService: props.setBindingForService,
        onOpenSettings: props.onOpenSettings,
        onReconnectProfile: props.onReconnectProfile,
    });
    handlersRef.current = {
        setBindingForService: props.setBindingForService,
        onOpenSettings: props.onOpenSettings,
        onReconnectProfile: props.onReconnectProfile,
    };

    const setBindingForService = React.useCallback((serviceId: string, binding: ConnectedServicesServiceBinding) => {
        setBindingsByServiceId((prev) => ({ ...prev, [serviceId]: binding }));
        handlersRef.current.setBindingForService(serviceId, binding);
    }, []);
    const openSettings = React.useCallback((serviceId: string) => {
        handlersRef.current.onOpenSettings(serviceId);
    }, []);
    const reconnectProfileHandler = React.useCallback((serviceId: string, profileId: string) => {
        handlersRef.current.onReconnectProfile?.(serviceId, profileId);
    }, []);
    // Presence (not identity) of the reconnect handler is a real render input:
    // without one the builder routes the reauth row to the settings action.
    const reconnectProfile = typeof props.onReconnectProfile === 'function'
        ? reconnectProfileHandler
        : undefined;

    const listModel = React.useMemo(() => {
        return buildNewSessionConnectedServicesSelectionListModel({
            supportedServiceIds: props.supportedServiceIds,
            profileOptionsByServiceId: props.profileOptionsByServiceId,
            accountGroupOptionsByServiceId: props.accountGroupOptionsByServiceId,
            bindingsByServiceId,
            defaultProfileIdByServiceId: props.defaultProfileIdByServiceId,
            quotaBadgesByKey,
            setBindingForService,
            onOpenSettings: openSettings,
            translate: t,
            resolveServiceTitle: (serviceId) => resolveConnectedServiceDisplayName(serviceId as ConnectedServiceId, t),
            renderSelectionIcon: ({ selected, variant }) => <SelectionStateIcon selected={selected} variant={variant} />,
            renderSettingsIcon: () => <SettingsActionIcon />,
            renderQuotaBadges: (badges) => <ConnectedServiceQuotaBadgesView badges={badges} />,
            renderNeedsReauthPill: () => (
                <StatusPill
                    variant="stale"
                    label={t('connectedServices.list.needsReauth')}
                    hideDot
                />
            ),
            onReconnectProfile: reconnectProfile,
            resolveOptionAvailability: props.resolveOptionAvailability,
        });
    }, [
        bindingsByServiceId,
        openSettings,
        props.accountGroupOptionsByServiceId,
        props.defaultProfileIdByServiceId,
        props.profileOptionsByServiceId,
        // Kept as a dependency on purpose: unlike the handlers above, this one is
        // INVOKED during the build and its result is baked into every option's
        // `disabled` / `subtitle` / icon variant, so a stale reference would
        // freeze availability. The settings page supplies it as a memoised callback.
        props.resolveOptionAvailability,
        props.supportedServiceIds,
        quotaBadgesByKey,
        reconnectProfile,
        setBindingForService,
    ]);

    return (
        <View style={[styles.container, { maxHeight: props.maxHeight }]}>
            <SelectionList
                testID="new-session.connected-services.selection-list"
                rootStep={listModel.rootStep}
                selectedOptionId={listModel.selectedOptionId}
                maxHeight={props.maxHeight}
                heightBehavior={resolvePopoverSelectionListHeightBehavior()}
                keyboardHintsEnabled={false}
                onRequestClose={() => {
                    props.requestClose?.();
                }}
                onSelect={() => {
                    props.requestClose?.();
                }}
            />
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        width: '100%',
        backgroundColor: theme.colors.background.canvas,
        flexShrink: 1,
    },
}));
