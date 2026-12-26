import * as React from 'react';
import { Pressable, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useThemeSkin } from '@/theme/skins/ThemeSkinContext';
import { failureReasonText } from '@/utils/errors/describeFailure';
import { useDeviceType } from '@/utils/platform/responsive';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import { resolveTerminalErrorCopy } from '@/components/sessions/terminal/terminalErrorCopy';
import { EmbeddedTerminalToolbarIconButton } from './EmbeddedTerminalToolbarIconButton';
import { embeddedTerminalPaneStyles } from './embeddedTerminalPaneStyles';
import type { EmbeddedTerminalPaneController } from './types';
import { Icon } from '@/components/ui/icons/Icon';

export type EmbeddedTerminalPaneFrameProps = Readonly<{
    /** Names the terminal in its own toolbar. Without it the terminal is the page: no toolbar, no frame. */
    title?: string;
    controller: EmbeddedTerminalPaneController;
    surface: React.ReactNode;
    /** Below the terminal, above the keyboard. */
    footer?: React.ReactNode;
    keyboardBottomInset?: number;
    /** What covers the bottom of the pane while no keyboard does: a phone's tab bar, or its gesture area. */
    bottomInset?: number;
    onRequestClose?: (() => void) | null;
    onPaste?: (() => void) | null;
    toolbarActionsStart?: React.ReactNode;
    testIdPrefix?: string | null;
    platformOS?: 'web' | 'ios' | 'android';
}>;

function resolveInset(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
    return Math.max(0, value);
}

export const EmbeddedTerminalPaneFrame = React.memo(function EmbeddedTerminalPaneFrame(props: EmbeddedTerminalPaneFrameProps) {
    const { theme } = useUnistyles();
    const styles = embeddedTerminalPaneStyles;
    const phone = useDeviceType() === 'phone';
    const skin = useThemeSkin().terminal;
    const bottomInset = Math.max(resolveInset(props.keyboardBottomInset), resolveInset(props.bottomInset));
    const terminalSurfaceStyle = props.title === undefined
        ? [styles.terminalSurface, styles.terminalPage, phone ? styles.terminalPagePhone : skin?.page]
        : styles.terminalSurface;

    const testId = React.useCallback(
        (suffix: string) => (props.testIdPrefix ? `${props.testIdPrefix}-${suffix}` : undefined),
        [props.testIdPrefix],
    );

    const onCopyUrl = React.useCallback(() => {
        const url = props.controller.detectedUrl?.url ?? '';
        if (!url) return;
        void setClipboardStringSafe(url);
    }, [props.controller.detectedUrl?.url]);

    const onOpenUrl = React.useCallback(() => {
        const url = props.controller.detectedUrl?.url ?? '';
        if (!url) return;
        void openExternalUrl(url, props.platformOS === 'web' ? { platformOS: 'web' } : undefined);
    }, [props.controller.detectedUrl?.url, props.platformOS]);

    // Connecting again keeps the screen in sight under a small badge; only a terminal with nothing to show yet,
    // or one that failed or ended, is covered.
    const isReconnecting = props.controller.status === 'reconnecting';
    const shouldShowOverlay = props.controller.status !== 'connected' && !isReconnecting;
    const waitingCopy = props.controller.status !== 'error' && props.controller.status !== 'exited'
        ? resolveTerminalErrorCopy(props.controller.error)
        : null;

    const overlayTitle = props.controller.status === 'error'
        ? t('common.error')
        : props.controller.status === 'exited'
            ? t('common.unavailable')
            : waitingCopy
                ? t('common.loading')
                : null;

    const overlayBody = React.useMemo(() => {
        if (props.controller.status !== 'error') {
            if (props.controller.status === 'exited') return t('errors.tryAgain');
            // Connecting while it waits for something (the machine to come back): say what it waits for.
            const waitingFor = resolveTerminalErrorCopy(props.controller.error);
            return waitingFor ? t(waitingFor.bodyKey) : t('common.loading');
        }
        const copy = resolveTerminalErrorCopy(props.controller.error);
        if (copy) return t(copy.bodyKey);
        return failureReasonText(props.controller.error) || t('errors.tryAgain');
    }, [props.controller.error, props.controller.status]);

    const reconnectingLabel = React.useMemo(() => {
        const waitingFor = resolveTerminalErrorCopy(props.controller.error);
        return waitingFor ? t(waitingFor.bodyKey) : t('terminalEmbedded.reconnecting');
    }, [props.controller.error]);

    return (
        <View testID={testId('root')} style={bottomInset > 0 ? [styles.container, { paddingBottom: bottomInset }] : styles.container}>
            {props.title === undefined ? null : (
                <View style={styles.toolbar}>
                    <View style={styles.toolbarLeft}>
                        <Icon name="terminal" size={16} color={theme.colors.text.secondary} />
                        <Text style={styles.toolbarTitle} numberOfLines={1}>
                            {props.title}
                        </Text>
                    </View>
                    <View style={styles.toolbarRight}>
                        {props.toolbarActionsStart}
                        {props.onPaste ? (
                            <EmbeddedTerminalToolbarIconButton
                                testID={testId('paste')}
                                accessibilityLabel={t('common.paste')}
                                onPress={props.onPaste}
                                icon="clipboard"
                            />
                        ) : null}
                        <EmbeddedTerminalToolbarIconButton
                            testID={testId('clear')}
                            accessibilityLabel={t('common.reset')}
                            onPress={props.controller.clearTerminal}
                            icon="trash"
                        />
                        <EmbeddedTerminalToolbarIconButton
                            testID={testId('restart')}
                            accessibilityLabel={t('common.refresh')}
                            onPress={props.controller.requestRestart}
                            icon="arrow-clockwise"
                        />
                        {props.onRequestClose ? (
                            <EmbeddedTerminalToolbarIconButton
                                testID={testId('close')}
                                accessibilityLabel={t('common.close')}
                                onPress={props.onRequestClose}
                                icon="x"
                            />
                        ) : null}
                    </View>
                </View>
            )}

            {props.controller.detectedUrl?.url ? (
                <View testID={testId('url-banner')} style={styles.banner}>
                    <Text style={styles.bannerUrl} numberOfLines={1}>
                        {props.controller.detectedUrl.url}
                    </Text>
                    <View style={styles.bannerActions}>
                        <PrimaryCircleIconButton
                            active={false}
                            testID={testId('url-copy')}
                            accessibilityLabel={t('common.copy')}
                            onPress={onCopyUrl}
                        >
                            <Icon name="copy" size={16} color={theme.colors.text.primary} />
                        </PrimaryCircleIconButton>
                        <PrimaryCircleIconButton
                            active={false}
                            testID={testId('url-open')}
                            accessibilityLabel={t('common.open')}
                            onPress={onOpenUrl}
                        >
                            <Icon name="arrow-square-out" size={16} color={theme.colors.text.primary} />
                        </PrimaryCircleIconButton>
                        <PrimaryCircleIconButton
                            active={false}
                            testID={testId('url-dismiss')}
                            accessibilityLabel={t('common.close')}
                            onPress={props.controller.dismissDetectedUrl}
                        >
                            <Icon name="x" size={16} color={theme.colors.text.primary} />
                        </PrimaryCircleIconButton>
                    </View>
                </View>
            ) : null}

            <View testID={testId('surface')} style={terminalSurfaceStyle}>
                {props.surface}
                {isReconnecting ? (
                    <View testID={testId('reconnecting')} style={styles.reconnecting} pointerEvents="none">
                        <Text style={styles.reconnectingLabel}>{reconnectingLabel}</Text>
                    </View>
                ) : null}
                {shouldShowOverlay ? (
                    <View testID={testId('overlay')} style={styles.overlay} pointerEvents="auto">
                        {overlayTitle ? <Text style={styles.overlayTitle}>{overlayTitle}</Text> : null}
                        <Text testID={testId('overlay-body')} style={styles.overlayBody}>{overlayBody}</Text>

                        {props.controller.status === 'error' ? (
                            <Pressable testID={testId('retry')} onPress={props.controller.retryConnect} style={styles.overlayRetry}>
                                <Text style={styles.overlayRetryLabel}>{t('common.retry')}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
            </View>
            {props.footer}
        </View>
    );
});
