import type { KeyboardCommand } from './types';

export const defaultKeyboardCommands: readonly KeyboardCommand[] = [
    {
        id: 'composer.focus',
        defaultBinding: { binding: 'Mod+I' },
        settingsTitleKey: 'settingsKeyboard.commands.composerFocus',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'composer.sendImmediate',
        defaultBinding: { binding: 'Mod+Enter', allowInEditable: true },
        settingsTitleKey: 'settingsKeyboard.commands.composerSendImmediate',
    },
    {
        id: 'commandPalette.open',
        defaultBindings: [
            { binding: 'Alt+K', platforms: ['web'] },
            { binding: 'Mod+K', blockedSurfaces: ['web'] },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.commandPaletteOpen',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'mode.cycle',
        defaultBinding: { binding: 'Alt+Shift+M', allowInEditable: true },
        settingsTitleKey: 'settingsKeyboard.commands.modeCycle',
    },
    {
        id: 'shortcutsHelp.open',
        defaultBinding: { binding: '?' },
        settingsTitleKey: 'settingsKeyboard.commands.shortcutsHelpOpen',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.new',
        defaultBindings: [
            // Cmd types nothing, so it also works from inside the terminal; Ctrl+N belongs to the program there.
            { binding: 'Mod+N', platforms: ['macos'], desktopAppOnly: true, allowInEditable: true },
            { binding: 'Mod+N', platforms: ['windows', 'linux'], desktopAppOnly: true },
            { binding: 'Alt+N', platforms: ['web'] },
            { binding: 'Mod+Shift+N', blockedSurfaces: ['web'] },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionNew',
    },
    {
        id: 'session.mru.next',
        defaultBindings: [
            { binding: 'Alt+PageDown', platforms: ['web'] },
            { binding: 'Ctrl+Tab', blockedSurfaces: ['web'] },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionMruNext',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.mru.previous',
        defaultBindings: [
            { binding: 'Alt+PageUp', platforms: ['web'] },
            { binding: 'Ctrl+Shift+Tab', blockedSurfaces: ['web'] },
        ],
        settingsTitleKey: 'settingsKeyboard.commands.sessionMruPrevious',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveUp',
        defaultBinding: { binding: 'Alt+Shift+ArrowUp' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveUp',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveDown',
        defaultBinding: { binding: 'Alt+Shift+ArrowDown' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveDown',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveToFolder',
        defaultBinding: { binding: 'Alt+Shift+F' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveToFolder',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.row.moveToWorkspaceRoot',
        defaultBinding: { binding: 'Alt+Shift+R' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsRowMoveToWorkspaceRoot',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.toggleFocused',
        defaultBinding: { binding: 'Space', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionToggleFocused',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.extendUp',
        defaultBinding: { binding: 'Shift+ArrowUp', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionExtendUp',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.extendDown',
        defaultBinding: { binding: 'Shift+ArrowDown', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionExtendDown',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.selectAll',
        defaultBinding: { binding: 'Mod+A', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionSelectAll',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'sessions.selection.clear',
        defaultBinding: { binding: 'Escape', platforms: ['web'] },
        settingsTitleKey: 'settingsKeyboard.commands.sessionsSelectionClear',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.visible.next',
        defaultBinding: { binding: 'Alt+ArrowDown' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionVisibleNext',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'session.visible.previous',
        defaultBinding: { binding: 'Alt+ArrowUp' },
        settingsTitleKey: 'settingsKeyboard.commands.sessionVisiblePrevious',
        when: (context) => !context.isEditableTarget,
    },
    {
        id: 'settings.open',
        settingsTitleKey: 'settingsKeyboard.commands.settingsOpen',
    },
];
