import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { Icon } from '@/components/ui/icons/Icon';
import { PressableSurface } from '@/components/ui/interaction/PressableSurface';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { collectProjectMapTodos } from '@/sync/domains/projectMap/projectMapEdits';
import { projectMapFilePath } from '@piggercode/protocol';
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

/** What an item, or without one the whole map, says is still to do, and that as a prompt. */
export function useProjectMapScopedPrompt(itemId: string | null, leftOut: ReadonlySet<string>) {
    const root = useProjectMap((state) => state.doc.root);
    const folderName = useProjectMapFolderName();
    const { folder } = useProjectMapController().target;
    const scopeId = itemId ?? root.id;
    const todos = React.useMemo(() => collectProjectMapTodos(root, scopeId), [root, scopeId]);
    const prompt = React.useMemo(
        () => buildProjectMapPrompt({ root, scopeId, leftOut, folderName, file: projectMapFilePath(folder) }),
        [folder, folderName, leftOut, root, scopeId],
    );
    return { todos, prompt };
}

export type ProjectMapPromptSectionProps = ReturnType<typeof useProjectMapScopedPrompt> & Readonly<{
    leftOut: ReadonlySet<string>;
    onToggleLeftOut: (id: string) => void;
}>;

/** Chooses what goes into the prompt and shows it. */
export function ProjectMapPromptSection({ todos, prompt, leftOut, onToggleLeftOut }: ProjectMapPromptSectionProps) {
    const styles = stylesheet;
    const editable = useProjectMap((state) => state.editable);
    return (
        <>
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
                                onPress={() => onToggleLeftOut(node.id)}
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
                    {t(todos.length > 0 ? 'projectMap.send.noneTicked'
                        : editable ? 'projectMap.send.nothingAnywhere' : 'projectMap.notice.readOnlyBody')}
                </Text>
            )}
        </>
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
