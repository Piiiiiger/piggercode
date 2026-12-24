import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { Icon } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { collectProjectMapTodos } from '@/sync/domains/projectMap/projectMapEdits';
import { projectMapFilePath } from '@/sync/domains/projectMap/projectMapFile';
import { t } from '@/text';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

import { projectMapItemTitle, useProjectMap, useProjectMapController, useProjectMapFolderName } from '../projectMapContext';
import type { ProjectMapState } from '../projectMapController';
import { buildProjectMapPrompt, countProjectMapPromptItemsInside } from '../projectMapPrompt';

const COPIED_MS = 2000;

const stylesheet = StyleSheet.create((theme) => ({
    section: {
        gap: 10,
    },
    title: {
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.primary,
        ...Typography.default('semiBold'),
    },
    quiet: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
    },
    todo: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        minHeight: 36,
        marginHorizontal: -6,
        paddingVertical: 5,
        paddingHorizontal: 6,
        borderRadius: 8,
    },
    todoText: {
        flex: 1,
        minWidth: 0,
    },
    todoName: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text.primary,
    },
    tick: {
        color: theme.colors.text.primary,
    },
    tickOff: {
        color: theme.colors.text.secondary,
    },
    preview: {
        maxHeight: 280,
        borderRadius: 9,
        backgroundColor: theme.colors.surface.inset,
    },
    previewContent: {
        paddingVertical: 10,
        paddingHorizontal: 12,
    },
    previewText: {
        fontSize: 12.5,
        lineHeight: 20,
        color: theme.colors.text.primary,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
    },
}));

/** What the chosen part of the map (or, when asked for, all of it) says is still to do, as a prompt. */
export function useProjectMapSelectedPrompt() {
    const root = useProjectMap((state) => state.doc.root);
    const selectedId = useProjectMap((state) => state.selectedId);
    const folderName = useProjectMapFolderName();
    const { folder } = useProjectMapController().target;
    const [scope, setScope] = React.useState<'selected' | 'all'>('selected');
    const [leftOut, setLeftOut] = React.useState<ReadonlySet<string>>(new Set());

    const scopeId = scope === 'all' ? root.id : selectedId;
    const todos = React.useMemo(() => collectProjectMapTodos(root, scopeId), [root, scopeId]);
    const prompt = React.useMemo(
        () => buildProjectMapPrompt({ root, scopeId, leftOut, folderName, file: projectMapFilePath(folder) }),
        [folder, folderName, leftOut, root, scopeId],
    );
    const toggle = React.useCallback((id: string) => {
        setLeftOut((current) => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    }, []);
    return { scope, setScope, scopeId, todos, leftOut, toggle, prompt };
}

type SelectedPrompt = ReturnType<typeof useProjectMapSelectedPrompt>;

/** Chooses what goes into the prompt and shows it. */
export function ProjectMapPromptSection(props: Readonly<{ selected: SelectedPrompt }>) {
    const { scope, setScope, scopeId, todos, leftOut, toggle, prompt } = props.selected;
    const styles = stylesheet;
    const editable = useProjectMap((state) => state.editable);
    return (
        <View testID="project-map-prompt-section" style={styles.section}>
            <Text style={styles.title}>{t('projectMap.send.title')}</Text>
            <SegmentedTabBar<'selected' | 'all'>
                testIDPrefix="project-map-scope"
                tabs={[
                    { id: 'selected', label: t('projectMap.send.selected') },
                    { id: 'all', label: t('projectMap.send.all') },
                ]}
                activeTabId={scope}
                onSelectTab={setScope}
            />
            {todos.length > 0 ? (
                <View>
                    {todos.map(({ node, trail }) => {
                        const isIn = !leftOut.has(node.id);
                        const title = projectMapItemTitle(node);
                        const inside = countProjectMapPromptItemsInside(node, leftOut);
                        const where = trail.map((above) => projectMapItemTitle(above)).join(' › ') || t('projectMap.send.topLevel');
                        return (
                            <PressableSurface
                                key={node.id}
                                testID={`project-map-tick:${title}`}
                                accessibilityRole="checkbox"
                                accessibilityLabel={title}
                                accessibilityState={{ checked: isIn }}
                                focusRingRadius={8}
                                onPress={() => toggle(node.id)}
                                style={styles.todo}
                            >
                                <Icon name={isIn ? 'check-square' : 'square'} size={18} color={isIn ? styles.tick.color : styles.tickOff.color} />
                                <View style={styles.todoText}>
                                    <Text style={styles.todoName}>{title}</Text>
                                    <Text style={styles.quiet}>
                                        {inside > 0 ? `${where} · ${t('projectMap.send.including', { count: inside })}` : where}
                                    </Text>
                                </View>
                            </PressableSurface>
                        );
                    })}
                </View>
            ) : null}
            {prompt ? (
                <ScrollView
                    accessibilityLabel={t('projectMap.send.preview')}
                    nestedScrollEnabled
                    style={styles.preview}
                    contentContainerStyle={styles.previewContent}
                >
                    <Text testID="project-map-prompt" selectable style={styles.previewText}>{prompt.trimEnd()}</Text>
                </ScrollView>
            ) : (
                <Text testID="project-map-no-prompt" style={styles.quiet}>
                    {t(scopeId === null ? 'projectMap.send.pickFirst'
                        : todos.length > 0 ? 'projectMap.send.noneTicked'
                            : !editable ? 'projectMap.notice.readOnlyBody'
                                : scope === 'all' ? 'projectMap.send.nothingAnywhere' : 'projectMap.send.nothingInside')}
                </Text>
            )}
        </View>
    );
}

const isInFile = ({ save, rereadFailure }: ProjectMapState) => (save.kind === 'saved' || save.kind === 'idle') && rereadFailure === null;

/** What can be done with the prompt. The map is saved or looked at again first, so the agent reads what the prompt speaks of. */
export function ProjectMapPromptActions(props: Readonly<{ prompt: string; onOpenSession: (prompt: string) => void }>) {
    const { prompt, onOpenSession } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const [copied, setCopied] = React.useState(false);
    const [refused, setRefused] = React.useState<'notSaved' | 'lookFirst' | null>(null);
    const isSaved = useProjectMap(isInFile);
    React.useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), COPIED_MS);
        return () => clearTimeout(timer);
    }, [copied]);

    const makeSure = async () => {
        const sure = await controller.makeSure();
        // With everything in order it can only be that the map is another one now.
        setRefused(sure ? null : isInFile(controller.store.getState()) ? 'lookFirst' : 'notSaved');
        return sure;
    };
    const copy = async () => {
        // First of all: browsers allow copying only right after the press, not after a save that takes a while.
        if (await setClipboardStringSafe(prompt)) setCopied(true);
        else Modal.alert(t('common.error'), t('items.failedToCopyToClipboard'));
        await makeSure();
    };
    return (
        <View style={styles.section}>
            <View style={styles.actions}>
                <RoundButton
                    testID="project-map-new-session"
                    size="small"
                    title={t('projectMap.send.newSession')}
                    action={async () => { if (await makeSure()) onOpenSession(prompt); }}
                />
                <RoundButton
                    testID="project-map-copy-prompt"
                    size="small"
                    display="inverted"
                    title={t('projectMap.send.copy')}
                    action={copy}
                />
                <CopiedPill visible={copied} testID="project-map-copied" />
            </View>
            {refused === 'notSaved' && !isSaved ? <Text style={styles.quiet}>{t('projectMap.send.notSaved')}</Text> : null}
            {refused === 'lookFirst' ? <Text testID="project-map-look-first" style={styles.quiet}>{t('projectMap.send.lookFirst')}</Text> : null}
        </View>
    );
}
