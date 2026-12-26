import { Platform } from 'react-native';

import { Typography } from '@/constants/Typography';
import type { Theme } from '@/theme';

import { PIXEL_FONT, PIXEL_FONT_FAMILY } from './pixelFont';
import { lineAround, openFrame, tiled } from './skinStyles';
import type { ThemeSkin, ThemeSkinFonts, ThemeSkinGroup, ThemeSkinGroupRow, ThemeSkinSection, ThemeSkinSectionId } from './themeSkin';

/** The colours the skin draws with besides the theme's: the tag of each part of the list, folders, the open row, the ground. */
const LOOKS = {
    dark: {
        tags: { needsYou: '#FF6F9F', working: '#5BE08A', idle: '#A59BE0', projects: '#63C0FF' },
        onTag: '#1A1830',
        folder: '#FFCF5C',
        open: { fill: '#FFE66B', ink: '#1A1830' },
        ground: ['#221F3D', '#1A1830'],
    },
    light: {
        tags: { needsYou: '#D11F55', working: '#13783A', idle: '#6259AB', projects: '#1267B5' },
        onTag: '#FFFFFF',
        folder: '#8A5800',
        open: { fill: '#111111', ink: '#FFFFFF' },
        ground: ['#C4C4D2', '#DADAE6'],
    },
} as const;

/** The button's edges, lit from the top left. */
const BUTTON_LIGHT = '#FFC2D9';
const BUTTON_SHADE = '#C7447A';

const DOT = 2;
const TAG_HEIGHT = 22;
const TAG_LEFT = 8;
const PADDING = 4;
const PADDING_ENDS = 5;
const EDGE_LEFT = 12;
const EDGE_RIGHT = 6;
/** The pig takes a dot and a half of each of its own: whole dots on a screen with two to a px. */
const PIG_WIDTH = 21;

/** One weight and no slant: the font has no others, and made-up ones are smeared dots. */
function pixelFace(face: keyof ThemeSkinFonts): ThemeSkinFonts[keyof ThemeSkinFonts] {
    return {
        // Signs the font does not have come from the app's own.
        fontFamily: Platform.OS === 'web' ? `${PIXEL_FONT_FAMILY}, ${Typography.default(face).fontFamily}` : PIXEL_FONT_FAMILY,
        fontWeight: '400',
        fontStyle: 'normal',
        ...(Platform.OS === 'web' ? { WebkitFontSmoothing: 'none' } : null),
    };
}

const FONTS: ThemeSkinFonts = { regular: pixelFace('regular'), semiBold: pixelFace('semiBold'), italic: pixelFace('italic') };

/** 「像素」: an old game's menus. A font and pictures of square dots, frames with open corners, and ▶ on the open row. */
export function createPixelSkin(theme: Theme): ThemeSkin {
    const { colors } = theme;
    const look = theme.dark ? LOOKS.dark : LOOKS.light;
    const line = colors.border.surface;
    const frame = openFrame(line, DOT);
    const sides = `-${DOT}px 0 0 ${line}, ${DOT}px 0 0 ${line}`;
    const button = colors.button.primary;
    const raised = `${frame}, inset -3px -3px 0 ${BUTTON_SHADE}, inset 3px 3px 0 ${BUTTON_LIGHT}`;
    const small = { fontSize: 12, lineHeight: 18 } as const;
    const section = (id: ThemeSkinSectionId, color: string = look.tags[id]): ThemeSkinSection => ({
        color,
        titleColor: look.onTag,
        title: small,
        titleBox: { alignSelf: 'flex-end', height: TAG_HEIGHT, paddingHorizontal: 10, backgroundColor: look.tags[id] },
    });
    // The room for the line on top is the title's (`header`).
    const group: ThemeSkinGroup = {
        around: { marginBottom: 14 },
        rows: {
            marginRight: DOT,
            marginBottom: DOT,
            marginLeft: DOT,
            paddingVertical: PADDING_ENDS,
            paddingHorizontal: PADDING,
            backgroundColor: colors.surface.base,
            boxShadow: frame,
        },
        rowsPhone: null,
        rowsFolded: { paddingVertical: 0, boxShadow: `0 -${DOT}px 0 ${line}` },
    };
    const row: ThemeSkinGroupRow = {
        twoLines: false,
        lead: 'mark',
        mark: { slot: { width: PIG_WIDTH, alignSelf: 'center', marginTop: 0 }, running: { styleId: 'walkingPig', size: PIG_WIDTH } },
        reason: null,
        space: { marginHorizontal: 0, borderRadius: 0 },
        spaceBetween: null,
        box: { minHeight: 28, paddingRight: 10, paddingLeft: 22, borderRadius: 0 },
        boxPhone: null,
        title: small,
        second: { lineHeight: 18 },
        meta: null,
    };

    return {
        id: 'pixel',
        fonts: FONTS,
        dotFont: PIXEL_FONT,
        fontSizeStep: null,
        spinner: null,
        corners: 'square',
        pixelArt: true,
        iconStroke: 2,
        button: { borderRadius: 0, boxShadow: raised },
        ground: { backgroundColor: colors.background.canvas, ...tiled(`conic-gradient(${look.ground[0]} 25%, ${look.ground[1]} 0 50%, ${look.ground[0]} 0 75%, ${look.ground[1]} 0)`, 4) },
        sidebar: {
            masthead: null,
            newSession: {
                row: {
                    height: 38,
                    marginTop: DOT,
                    marginRight: EDGE_RIGHT + DOT,
                    marginBottom: 16,
                    marginLeft: EDGE_LEFT + DOT,
                    paddingRight: 14,
                    paddingLeft: 12,
                    borderRadius: 0,
                    backgroundColor: button.background,
                    boxShadow: raised,
                },
                color: button.tint,
                label: { ...small, color: button.tint },
                shortcut: { fontSize: 12, color: '#45102C' },
                fills: { hovered: '#FF93BA', pressed: '#F05C92' },
            },
            foot: {
                marginTop: 6,
                marginRight: EDGE_RIGHT + DOT,
                marginBottom: 12,
                marginLeft: EDGE_LEFT + DOT,
                borderTopWidth: 0,
                backgroundColor: colors.surface.base,
                boxShadow: frame,
            },
        },
        sessionList: {
            inset: { marginLeft: EDGE_LEFT, marginRight: EDGE_RIGHT },
            insetPhone: { marginLeft: 10, marginRight: 10 },
            sections: { needsYou: section('needsYou'), working: section('working'), idle: section('idle'), projects: section('projects', look.folder) },
            groups: { needsYou: group, working: group, idle: group },
            rows: {
                needsYou: { ...row, twoLines: true, box: { ...row.box, minHeight: 44 } },
                working: row,
                idle: row,
            },
            explorer: {
                titleLine: { position: 'absolute', right: DOT, bottom: 0, left: DOT, height: DOT, backgroundColor: line },
                titleLinePhone: null,
                cell: { marginHorizontal: DOT, backgroundColor: colors.surface.base, boxShadow: sides },
                firstCell: { paddingTop: PADDING_ENDS },
                lastCell: { marginBottom: DOT, paddingBottom: PADDING_ENDS, boxShadow: `${sides}, 0 ${DOT}px 0 ${line}` },
                row: { marginHorizontal: PADDING, borderRadius: 0 },
                rowMargin: PADDING,
                rowForMouse: { minHeight: 28 },
                rowTitle: null,
                rowLeader: null,
                rowMeta: null,
                sessionSpace: { marginRight: PADDING, borderRadius: 0 },
                session: { borderRadius: 0 },
                sessionForMouse: { compact: { height: 44 }, minimal: { height: 28 } },
                sessionStatus: { lineHeight: 16 },
            },
            header: { minHeight: TAG_HEIGHT, marginTop: 0, marginBottom: DOT, marginHorizontal: 0, paddingHorizontal: TAG_LEFT },
            headerPhone: { minHeight: 40 },
            headerEnd: {},
            headerCount: {},
            hovered: null,
            selected: {
                fill: { backgroundColor: look.open.fill, borderColor: look.open.fill },
                ink: look.open.ink,
                // ▶
                pointer: {
                    position: 'absolute',
                    top: '50%',
                    left: 8,
                    width: 0,
                    height: 0,
                    marginTop: -6,
                    ...lineAround(6, 'transparent'),
                    borderRightWidth: 0,
                    borderLeftWidth: 8,
                    borderLeftColor: look.open.ink,
                },
            },
            footRow: { marginHorizontal: 0, borderRadius: 0 },
        },
        window: {
            page: {
                space: { marginTop: 14, marginRight: 14, marginBottom: 12, marginLeft: 12, borderLeftWidth: 0, boxShadow: frame },
                frame: null,
                barHeight: 46,
                bar: { paddingRight: 12, paddingLeft: 14, borderBottomWidth: 0, backgroundColor: colors.surface.base },
                barLine: null,
                barStart: null,
                barName: null,
                barEnd: null,
                barTitle: { fontSize: 24, lineHeight: 28 },
                sessionBar: {
                    tile: { size: 28, logoSize: 22, box: { borderRadius: 0 }, logoColor: null, ring: null },
                    label: { box: {}, text: { fontSize: 12, color: colors.text.secondary } },
                    ground: null,
                },
                sessionRail: { box: { backgroundColor: colors.surface.base }, ground: null },
            },
            keyBar: null,
        },
        terminal: {
            page: { paddingTop: 14, paddingRight: 10, paddingBottom: 12, paddingLeft: 18 },
            lineHeight: 1.2,
        },
    };
}
