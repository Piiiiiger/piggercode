import { Asset } from 'expo-asset';
import { Platform, type ViewStyle } from 'react-native';

import type { Theme } from '@/theme';

import { tiled } from './skinStyles';
import type { ThemeSkin, ThemeSkinFonts, ThemeSkinGroup, ThemeSkinGroupRow, ThemeSkinSection } from './themeSkin';

/** A book's type, with a Chinese one behind it that each system has. */
const SERIF = Platform.select({
    web: 'Charter, "Songti SC", STSong, "Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", serif',
    ios: 'Songti SC',
    default: 'serif',
});
const FONTS: ThemeSkinFonts = {
    regular: { fontFamily: SERIF, fontWeight: '400', fontStyle: 'normal' },
    semiBold: { fontFamily: SERIF, fontWeight: '700', fontStyle: 'normal' },
    italic: { fontFamily: SERIF, fontWeight: '400', fontStyle: 'italic' },
};

/**
 * The fibres of the paper: brown noise, so faint that the words on it read as on a plain ground. A picture of 256 dots, two
 * to a px; drawing the noise in the page each time would cost every scroll over it.
 */
const GRAIN: number = require('@/assets/images/paper-grain.png');
const GRAIN_TILE = 128;

function paperOf(color: string): ViewStyle {
    return { backgroundColor: color, ...(Platform.OS === 'web' ? tiled(`url("${Asset.fromModule(GRAIN).uri}")`, GRAIN_TILE) : null) };
}

/** The seal's own ink, the same red in both modes. */
const SEAL_WORDS = '#FFF6E8';

const EDGE_LEFT = 16;
const EDGE_RIGHT = 20;
const TITLE_HEIGHT = 44;
const PAGE_BAR_HEIGHT = 86;

/** Two thin rules, one pixel apart, along the bottom of what they stand in. */
const doubleRule = (color: string): ViewStyle => ({
    position: 'absolute',
    right: 0,
    bottom: 0,
    left: 0,
    height: 3,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderTopColor: color,
    borderBottomColor: color,
});

/** 「纸墨」: a printed page. Serif type, thin rules, dotted leaders, and a red seal on what waits for the reader. */
export function createPrintSkin(theme: Theme): ThemeSkin {
    const { colors } = theme;
    const ink = colors.border.strong;
    const rule = colors.border.default;
    const red = colors.text.link;
    const quiet = colors.text.secondary;
    const square = { borderRadius: 0 } as const;
    const paper = paperOf(colors.background.canvas);
    const section = (titleColor: string, color: string = titleColor): ThemeSkinSection => ({
        color,
        titleColor,
        title: { fontSize: 18, lineHeight: 26 },
        titleBox: {},
    });
    // The rule under a title is the top edge of its rows; it stays while they are folded.
    const group = (color: string): ThemeSkinGroup => ({
        around: { marginBottom: 8 },
        rows: { paddingTop: 4, borderTopWidth: 1, borderTopColor: color },
        rowsPhone: null,
        rowsFolded: { paddingTop: 0 },
    });
    const row: ThemeSkinGroupRow = {
        twoLines: false,
        lead: 'mark',
        mark: null,
        reason: null,
        space: { marginHorizontal: 0, ...square },
        spaceBetween: null,
        box: { minHeight: 34, paddingHorizontal: 8, ...square },
        boxPhone: null,
        title: { fontSize: 15, lineHeight: 21, ...FONTS.semiBold },
        second: { color: quiet },
        meta: { color: quiet },
    };

    return {
        id: 'print',
        fonts: FONTS,
        dotFont: null,
        fontSizeStep: null,
        spinner: 'classicRing',
        corners: 'square',
        pixelArt: false,
        iconStroke: null,
        button: null,
        ground: paper,
        sidebar: {
            masthead: {
                box: {
                    marginRight: EDGE_RIGHT,
                    marginLeft: EDGE_LEFT,
                    paddingTop: 3,
                    paddingBottom: 8,
                    borderTopWidth: 3,
                    borderBottomWidth: 1,
                    borderTopColor: ink,
                    borderBottomColor: ink,
                },
                // A serif reaches further below its line than the app's font: at less than 42 the text cuts off the feet of its g.
                name: { fontSize: 28, lineHeight: 42, color: colors.text.primary, ...FONTS.semiBold },
                day: { fontSize: 12, lineHeight: 17, letterSpacing: 1.4, color: quiet },
            },
            newSession: {
                row: {
                    height: 40,
                    marginTop: 0,
                    marginRight: EDGE_RIGHT,
                    marginBottom: 0,
                    marginLeft: EDGE_LEFT,
                    paddingRight: 4,
                    paddingLeft: 4,
                    borderBottomWidth: 1,
                    borderBottomColor: rule,
                    ...square,
                },
                color: colors.text.primary,
                label: { fontSize: 15, color: colors.text.primary, ...FONTS.semiBold },
                shortcut: { color: quiet },
                fills: { hovered: colors.surface.pressed, pressed: colors.surface.selected },
            },
            foot: { marginRight: EDGE_RIGHT, marginLeft: EDGE_LEFT, borderTopWidth: 1, borderTopColor: ink },
        },
        sessionList: {
            inset: { marginLeft: EDGE_LEFT, marginRight: EDGE_RIGHT },
            insetPhone: { marginLeft: 16, marginRight: 16 },
            sections: {
                needsYou: section(red),
                working: section(colors.text.primary, red),
                idle: section(colors.text.primary, quiet),
                projects: section(colors.text.primary, quiet),
            },
            groups: { needsYou: { ...group(red), rows: { borderTopWidth: 1, borderTopColor: red } }, working: group(ink), idle: group(ink) },
            rows: {
                needsYou: {
                    ...row,
                    twoLines: true,
                    lead: 'none',
                    reason: {
                        box: {
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            backgroundColor: colors.button.primary.background,
                            boxShadow: `inset 0 0 0 1.5px rgba(255,246,232,0.55)`,
                            transform: [{ rotate: '-2.5deg' }],
                        },
                        text: { color: SEAL_WORDS, letterSpacing: 1, ...FONTS.semiBold },
                    },
                    box: { ...row.box, minHeight: 58, borderBottomWidth: 1, borderBottomColor: rule },
                    boxPhone: { minHeight: 64 },
                    title: { fontSize: 17, lineHeight: 23, ...FONTS.semiBold },
                },
                working: row,
                idle: row,
            },
            explorer: {
                titleLine: null,
                titleLinePhone: null,
                cell: {},
                firstCell: { paddingTop: 4, borderTopWidth: 1, borderTopColor: ink },
                lastCell: {},
                row: { marginHorizontal: 0, ...square },
                rowMargin: 0,
                rowForMouse: { minHeight: 34 },
                rowTitle: { flexGrow: 0, flexBasis: 'auto', fontSize: 14.5 },
                rowLeader: {
                    flex: 1,
                    marginLeft: 4,
                    ...(Platform.OS === 'web' ? { alignSelf: 'flex-end', marginBottom: 12, borderBottomWidth: 2, borderBottomColor: rule, borderStyle: 'dotted' } : null),
                },
                rowMeta: { color: quiet },
                sessionSpace: { marginRight: 0, ...square },
                session: square,
                sessionForMouse: { compact: { height: 46 }, minimal: { height: 34 } },
                sessionStatus: { lineHeight: 14 },
            },
            header: { minHeight: TITLE_HEIGHT, marginTop: 0, marginHorizontal: 0, paddingTop: 10, paddingHorizontal: 2 },
            headerPhone: { minHeight: 46 },
            headerEnd: {},
            headerCount: { fontSize: 15, color: colors.text.tertiary, ...FONTS.regular },
            hovered: { backgroundColor: colors.surface.pressed },
            selected: { fill: { backgroundColor: colors.surface.selected, borderColor: 'transparent', boxShadow: `inset 3px 0 0 ${red}` }, ink: null, pointer: null },
            footRow: { marginHorizontal: 0, ...square },
        },
        window: {
            page: {
                // Room inside the page, so that the line to the sidebar stays where the sidebar ends.
                space: { paddingRight: 26, paddingBottom: 22, paddingLeft: 24 },
                frame: null,
                barHeight: PAGE_BAR_HEIGHT,
                bar: { paddingTop: 16, paddingRight: 0, paddingLeft: 10, borderBottomWidth: 0, ...paper },
                barLine: doubleRule(ink),
                barStart: null,
                barName: null,
                barEnd: null,
                barTitle: { fontSize: 28, lineHeight: 36, ...FONTS.semiBold },
                sessionBar: { tile: null, label: { box: {}, text: { fontSize: 15, color: quiet } }, ground: null },
                sessionRail: { box: paper, ground: null },
            },
            keyBar: null,
        },
        terminal: {
            // A thin rule around the screen, the paper, and one more rule.
            page: {
                marginTop: 16,
                marginRight: 6,
                marginBottom: 6,
                marginLeft: 6,
                paddingTop: 16,
                paddingRight: 12,
                paddingBottom: 14,
                paddingLeft: 20,
                boxShadow: `0 0 0 1px ${ink}, 0 0 0 5px ${colors.surface.base}, 0 0 0 6px ${rule}`,
            },
            lineHeight: 1.2,
        },
    };
}
