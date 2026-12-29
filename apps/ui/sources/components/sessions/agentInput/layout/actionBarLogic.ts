export type AgentInputActionBarLayout = 'wrap' | 'scroll' | 'collapsed';

export type AgentInputActionBarActionFlags = Readonly<{
    showPermissionChip: boolean;
    hasProfile: boolean;
    hasEnvVars: boolean;
    hasAgent: boolean;
    hasRecipient: boolean;
    hasDelivery: boolean;
    hasExtraActionChips: boolean;
    hasMachine: boolean;
    hasPath: boolean;
    hasResume: boolean;
    hasFiles: boolean;
}>;

export function getHasAnyAgentInputActions(flags: AgentInputActionBarActionFlags): boolean {
    return Boolean(
        flags.showPermissionChip ||
        flags.hasProfile ||
        flags.hasEnvVars ||
        flags.hasAgent ||
        flags.hasRecipient ||
        flags.hasDelivery ||
        flags.hasExtraActionChips ||
        flags.hasMachine ||
        flags.hasPath ||
        flags.hasResume ||
        flags.hasFiles
    );
}

export function shouldShowSecondaryControlRow(
    actionBarLayout: AgentInputActionBarLayout,
    hasSecondaryControls: boolean,
): boolean {
    // Secondary controls keep their own row in both "wrap" and "scroll" layouts.
    // Only the "collapsed" layout moves them into the popover menu.
    return actionBarLayout !== 'collapsed' && hasSecondaryControls;
}

export function resolveAgentInputActionBarLayout(params: Readonly<{
    configuredLayout: AgentInputActionBarLayout | 'auto' | null | undefined;
    platform: string;
    isMobileLayout: boolean;
}>): AgentInputActionBarLayout {
    if (
        params.configuredLayout === 'wrap'
        || params.configuredLayout === 'scroll'
        || params.configuredLayout === 'collapsed'
    ) {
        return params.configuredLayout;
    }

    if (params.platform === 'web') return 'scroll';
    return params.isMobileLayout ? 'scroll' : 'wrap';
}
