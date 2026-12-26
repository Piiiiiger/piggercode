import { Platform } from 'react-native';

import { TERMINAL_WEB_FONT_STACK, FontFamilies } from '@/constants/Typography';
import type { Theme } from '@/theme';

import { facesFromFiles, lineAround } from './skinStyles';
import type { ThemeSkin, ThemeSkinFonts, ThemeSkinGroup, ThemeSkinGroupRow, ThemeSkinSection } from './themeSkin';

/** The terminal's own type everywhere. The web and iOS have real weights of it; Android has a file for each face. */
const FONTS: ThemeSkinFonts = Platform.OS === 'android' ? facesFromFiles(FontFamilies.mono) : {
    regular: { fontFamily: Platform.OS === 'web' ? TERMINAL_WEB_FONT_STACK : 'Menlo', fontWeight: '400', fontStyle: 'normal' },
    semiBold: { fontFamily: Platform.OS === 'web' ? TERMINAL_WEB_FONT_STACK : 'Menlo', fontWeight: '700', fontStyle: 'normal' },
    italic: { fontFamily: Platform.OS === 'web' ? TERMINAL_WEB_FONT_STACK : 'Menlo', fontWeight: '400', fontStyle: 'italic' },
};

/** A title stands on its frame's line: the line runs through the middle of it. */
const TITLE_HEIGHT = 24;
const TITLE_HEIGHT_PHONE = 40;
const LINE = 1;
/** The page's title stands at the height of the window's own buttons, which are 22 px down. */
const PAGE_BAR_HEIGHT = 30;
const PAGE_GAP = 10;
/** The ground a title keeps free of the line, on both sides. */
const PATCH = 7;

/**
 * 「终端」: the app as a program in a terminal. One ground, frames of a single line with their titles on it, the terminal's
 * type, and the open session as a filled line.
 */
export function createTerminalSkin(theme: Theme): ThemeSkin {
    const { colors } = theme;
    const ground = colors.background.canvas;
    const square = { borderRadius: 0 } as const;
    /** Behind what stands on a line, so that the line stops there. */
    const patch = { backgroundColor: ground, paddingHorizontal: PATCH } as const;
    const needsYou = colors.text.link;
    const working = colors.state.success.foreground;
    const idle = colors.text.tertiary;
    const projects = colors.state.info.foreground;
    const section = (color: string): ThemeSkinSection => ({ color, titleColor: color, title: { fontSize: 12.5 }, titleBox: patch });
    // The frame starts in the middle of the title, which is drawn over it (`header`).
    const group = (color: string): ThemeSkinGroup => ({
        around: { marginBottom: 2 },
        rows: { marginTop: -TITLE_HEIGHT / 2, paddingTop: TITLE_HEIGHT / 2 - LINE, paddingBottom: 5, ...lineAround(LINE, color) },
        rowsPhone: { marginTop: -TITLE_HEIGHT_PHONE / 2, paddingTop: TITLE_HEIGHT_PHONE / 2 - LINE },
        rowsFolded: { paddingBottom: 6, borderRightWidth: 0, borderBottomWidth: 0, borderLeftWidth: 0 },
    });
    const row: ThemeSkinGroupRow = {
        twoLines: false,
        lead: 'mark',
        mark: null,
        reason: null,
        space: { marginHorizontal: 0, ...square },
        spaceBetween: null,
        box: { minHeight: 26, paddingHorizontal: 11, paddingVertical: 2, ...square },
        boxPhone: null,
        title: { fontSize: 12.5 },
        second: null,
        meta: null,
    };
    const sides = { borderLeftWidth: LINE, borderRightWidth: LINE, borderColor: projects } as const;
    const pageColor = colors.state.warning.foreground;
    const pageFrame = {
        position: 'absolute',
        top: PAGE_BAR_HEIGHT / 2,
        right: 0,
        bottom: 0,
        left: 0,
        borderRightWidth: LINE,
        borderLeftWidth: LINE,
        borderColor: pageColor,
    } as const;
    // A light theme keeps the dark screen the CLIs are drawn for: a panel on the page. A dark one is the page.
    const screenIsPage = colors.terminalScreen.background === colors.surface.base;

    return {
        id: 'terminal',
        fonts: FONTS,
        dotFont: null,
        fontSizeStep: null,
        spinner: 'braille',
        corners: 'square',
        pixelArt: false,
        iconStroke: null,
        button: null,
        ground: null,
        sidebar: null,
        sessionList: {
            inset: { marginLeft: 10 },
            insetPhone: { marginLeft: 10, marginRight: 10 },
            sections: { needsYou: section(needsYou), working: section(working), idle: section(idle), projects: section(projects) },
            groups: { needsYou: group(needsYou), working: group(working), idle: group(idle) },
            rows: {
                needsYou: { ...row, twoLines: true, box: { ...row.box, minHeight: 42, paddingVertical: 4 } },
                working: row,
                idle: row,
            },
            explorer: {
                titleLine: { position: 'absolute', top: TITLE_HEIGHT / 2, right: 0, bottom: 0, left: 0, borderTopWidth: LINE, ...sides },
                titleLinePhone: { top: TITLE_HEIGHT_PHONE / 2 },
                cell: sides,
                firstCell: null,
                lastCell: { paddingBottom: 5, borderBottomWidth: LINE },
                row: { marginHorizontal: 0, ...square },
                rowMargin: 0,
                rowForMouse: { minHeight: 26 },
                rowTitle: null,
                rowLeader: null,
                rowMeta: null,
                sessionSpace: { marginRight: 0, ...square },
                session: { ...square },
                sessionForMouse: { compact: { height: 42 }, minimal: { height: 26 } },
                sessionStatus: { lineHeight: 14 },
            },
            header: { minHeight: TITLE_HEIGHT, marginTop: 0, marginHorizontal: LINE, zIndex: 1 },
            headerPhone: { minHeight: TITLE_HEIGHT_PHONE },
            headerEnd: patch,
            headerCount: FONTS.regular,
            hovered: null,
            selected: {
                fill: { backgroundColor: colors.button.primary.background, borderColor: colors.button.primary.background },
                ink: colors.button.primary.tint,
                pointer: null,
            },
            footRow: { marginHorizontal: 0, ...square },
        },
        window: {
            page: {
                space: { marginTop: 22 - PAGE_BAR_HEIGHT / 2, marginRight: PAGE_GAP, marginBottom: PAGE_GAP, marginLeft: PAGE_GAP, borderLeftWidth: 0 },
                frame: { ...pageFrame, borderBottomWidth: LINE },
                barHeight: PAGE_BAR_HEIGHT,
                bar: { paddingLeft: PAGE_GAP, paddingRight: PAGE_GAP, borderBottomWidth: 0, backgroundColor: ground },
                barLine: { ...pageFrame, borderTopWidth: LINE },
                barStart: { backgroundColor: ground, paddingLeft: PATCH, marginRight: 0 },
                barName: { ...patch, marginRight: 0, flexGrow: 0, flexBasis: 'auto' },
                barEnd: { ...patch, marginLeft: 'auto' },
                barTitle: { color: pageColor, fontSize: 13, lineHeight: 20 },
                sessionBar: null,
                sessionRail: null,
            },
            keyBar: {
                // One step above what a key under the mouse is filled with, so that the filling shows.
                bar: { backgroundColor: colors.surface.selected },
                key: { color: colors.state.success.foreground },
                label: { fontSize: 12.5 },
            },
        },
        terminal: {
            page: screenIsPage
                ? { paddingTop: 0, paddingRight: 8, paddingBottom: 8, paddingLeft: PAGE_GAP + PATCH }
                : { marginRight: PAGE_GAP, marginBottom: PAGE_GAP, marginLeft: PAGE_GAP, paddingTop: 8, paddingRight: 8, paddingBottom: 8, paddingLeft: 12 },
            lineHeight: 1.15,
        },
    };
}
