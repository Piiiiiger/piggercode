import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { projectMapTrail } from '@/sync/domains/projectMap/projectMapEdits';
import type { ProjectMapItemKind } from '@/sync/domains/projectMap/projectMapFile';
import { t } from '@/text';

import { projectMapItemTitle, useProjectMap, useProjectMapController, useProjectMapFolderName } from '../projectMapContext';
import { ProjectMapField } from './ProjectMapField';

const stylesheet = StyleSheet.create((theme) => ({
    editor: {
        gap: 12,
    },
    quiet: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text.secondary,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    plus: {
        color: theme.colors.text.secondary,
    },
}));

export type ProjectMapItemEditorProps = Readonly<{
    itemId: string;
    /** The cards have no ＋ of their own: everything is added from here. */
    stacked: boolean;
    nameField: React.Ref<{ focus: () => void }>;
}>;

/** What the chosen item says, to read, and to change on a map that may be changed. */
export function ProjectMapItemEditor(props: ProjectMapItemEditorProps) {
    const { itemId } = props;
    const styles = stylesheet;
    const controller = useProjectMapController();
    const root = useProjectMap((state) => state.doc.root);
    const editable = useProjectMap((state) => state.editable);
    const folderName = useProjectMapFolderName();
    const trail = projectMapTrail(root, itemId);
    const node = trail[trail.length - 1];
    if (!node) return null;

    const isProject = trail.length === 1;
    const done = () => { void controller.settleAndSave(); };
    const where = isProject
        ? t('projectMap.item.wholeProject')
        : trail.slice(0, -1).map((above, index) => projectMapItemTitle(above, index === 0 ? folderName : undefined)).join(' › ');
    return (
        <View testID="project-map-item-editor" style={styles.editor}>
            <Text style={styles.quiet}>{where}</Text>
            <ProjectMapField
                testID="project-map-field-name"
                label={t('projectMap.item.name')}
                value={node.name}
                onType={(text) => controller.type(itemId, 'name', text)}
                onDone={done}
                inputRef={props.nameField}
            />
            {isProject || !editable ? null : (
                <SegmentedTabBar<ProjectMapItemKind>
                    testIDPrefix="project-map-state"
                    tabs={[
                        { id: 'have', label: t('projectMap.item.have') },
                        { id: 'todo', label: t('projectMap.item.todo') },
                        { id: 'done', label: t('projectMap.item.done') },
                    ]}
                    activeTabId={node.kind}
                    onSelectTab={(kind) => controller.setKind(itemId, kind)}
                />
            )}
            <ProjectMapField
                testID="project-map-field-about"
                label={t(isProject ? 'projectMap.item.aboutProject' : node.kind === 'todo' ? 'projectMap.item.aboutTodo' : 'projectMap.item.about')}
                value={node.desc}
                kind="growing"
                onType={(text) => controller.type(itemId, 'desc', text)}
                onDone={done}
            />
            {isProject || (node.kind === 'todo' && !node.path) ? null : (
                <ProjectMapField
                    testID="project-map-field-path"
                    label={t('projectMap.item.path')}
                    value={node.path}
                    kind="path"
                    onType={(text) => controller.type(itemId, 'path', text)}
                    onDone={done}
                />
            )}
            {isProject ? null : (
                <ProjectMapField
                    testID="project-map-field-note"
                    label={t('projectMap.item.note')}
                    value={node.note}
                    kind="lines"
                    onType={(text) => controller.type(itemId, 'note', text)}
                    onDone={done}
                />
            )}
            {editable ? (
                <View style={styles.actions}>
                    <ToolbarButton
                        testID="project-map-add-todo"
                        size="md"
                        label={t('projectMap.item.addTodoInside')}
                        icon={<Icon name="plus" size={14} color={styles.plus.color} />}
                        onPress={() => controller.addInside(itemId)}
                    />
                    {props.stacked && !isProject ? (
                        <ToolbarButton
                            testID="project-map-add-todo-below"
                            size="md"
                            label={t('projectMap.item.addBelow')}
                            icon={<Icon name="plus" size={14} color={styles.plus.color} />}
                            onPress={() => controller.addBelow(itemId)}
                        />
                    ) : null}
                    {isProject ? null : (
                        <ToolbarButton
                            testID="project-map-remove"
                            size="md"
                            label={t(node.kind === 'todo' ? 'projectMap.item.remove' : 'projectMap.item.takeOff')}
                            onPress={() => controller.remove(itemId)}
                        />
                    )}
                </View>
            ) : null}
            {isProject || node.kind === 'todo' || !editable ? null : <Text style={styles.quiet}>{t('projectMap.item.takeOffHint')}</Text>}
        </View>
    );
}
