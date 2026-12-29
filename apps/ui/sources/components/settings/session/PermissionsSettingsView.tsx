import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { buildBackendTargetKey } from '@piggercode/protocol';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';
import { useSettingMutable } from '@/sync/domains/state/storage';
import { useEnabledAgentIds } from '@/agents/hooks/useEnabledAgentIds';
import { getAgentCore, type AgentId } from '@/agents/catalog/catalog';
import { getPermissionModeOptionsForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';

export const PermissionsSettingsView = React.memo(function PermissionsSettingsView() {
    const { theme } = useUnistyles();
    const popoverBoundaryRef = React.useRef<any>(null);

    const enabledAgentIds = useEnabledAgentIds();
    const [defaultPermissionByTargetKey, setDefaultPermissionByTargetKey] = useSettingMutable('sessionDefaultPermissionModeByTargetKey');

    const getDefaultPermission = React.useCallback((agent: AgentId): PermissionMode => {
        const targetKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId: agent });
        const raw = (defaultPermissionByTargetKey as any)?.[targetKey] as PermissionMode | undefined;
        return (raw ?? 'default') as PermissionMode;
    }, [defaultPermissionByTargetKey]);

    const setDefaultPermission = React.useCallback((agent: AgentId, mode: PermissionMode) => {
        const targetKey = buildBackendTargetKey({ kind: 'builtInAgent', agentId: agent });
        setDefaultPermissionByTargetKey({
            ...(defaultPermissionByTargetKey ?? {}),
            [targetKey]: mode,
        } as any);
    }, [defaultPermissionByTargetKey, setDefaultPermissionByTargetKey]);

    const [openProvider, setOpenProvider] = React.useState<null | AgentId>(null);

    return (
        <ItemList ref={popoverBoundaryRef} style={{ paddingTop: 0 }}>
            <ItemGroup title={t('settingsSession.defaultPermissions.title')} footer={t('settingsSession.defaultPermissions.footer')}>
                {enabledAgentIds.map((agentId, index) => {
                    const core = getAgentCore(agentId);
                    const mode = getDefaultPermission(agentId);
                    const showDivider = index < enabledAgentIds.length - 1;
                    return (
                        <DropdownMenu
                            key={agentId}
                            open={openProvider === agentId}
                            onOpenChange={(next) => setOpenProvider(next ? agentId : null)}
                            variant="selectable"
                            search={false}
                            selectedId={mode as any}
                            showCategoryTitles={false}
                            matchTriggerWidth={true}
                            connectToTrigger={true}
                            rowKind="item"
                            popoverBoundaryRef={popoverBoundaryRef}
                            itemTrigger={{
                                title: t(core.displayNameKey),
                                icon: <AgentIcon agentId={agentId} size={29} color={theme.colors.text.secondary} />,
                                itemProps: { showDivider },
                            }}
                            items={getPermissionModeOptionsForAgentType(agentId as any).map((opt) => ({
                                id: opt.value,
                                title: opt.label,
                                subtitle: opt.description,
                                icon: (
                                    <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                                        <Icon name={opt.icon as any} size={20} color={theme.colors.text.secondary} />
                                    </View>
                                ),
                            }))}
                            onSelect={(id) => {
                                setDefaultPermission(agentId, id as any);
                                setOpenProvider(null);
                            }}
                        />
                    );
                })}
            </ItemGroup>
        </ItemList>
    );
});

export default PermissionsSettingsView;
