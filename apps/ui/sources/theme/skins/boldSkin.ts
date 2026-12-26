import { Platform } from 'react-native';

import { FontFamilies, Typography } from '@/constants/Typography';
import type { Theme } from '@/theme';

import { boldCastColor } from './skinSurfaces';
import { facesFromFiles, lineAround, tiled } from './skinStyles';
import type { ThemeSkin, ThemeSkinFonts, ThemeSkinGroup, ThemeSkinGroupRow, ThemeSkinSection, ThemeSkinSectionId, ThemeSkinTile } from './themeSkin';

/** What stands on a coloured block, and the line around it, in both modes. */
const INK = '#121016';
/** Each part of the list has a block of its own colour. These are the skin's own: nothing outside it is drawn in them. */
const BLOCKS: Readonly<Record<ThemeSkinSectionId, string>> = {
    needsYou: '#FF6F98',
    working: '#4FE07F',
    idle: '#A88CFF',
    projects: '#45B1FF',
};
const DOTS = 'radial-gradient(rgba(14,11,24,0.13) 1.3px, rgba(14,11,24,0) 1.5px)';

const LINE = 2.5;
const PAGE_LINE = 3;
/** The height of a line of the explorer under a mouse. */
const MOUSE_ROW_HEIGHT = 29;
const RADIUS = 4;
/** How far a block's shadow stands out, to the right and below. */
const SHADOW = 4;
const EDGE_LEFT = 16;
const EDGE_RIGHT = 15;
const TITLE_HEIGHT = 30;

const shadow = (color: string, reach: number = SHADOW) => `${reach}px ${reach}px 0 ${color}`;

/** The app's own faces, with a heavier bold where the font has one: Android has a file for each face. */
const FONTS: ThemeSkinFonts = Platform.OS === 'android' ? facesFromFiles(FontFamilies.default) : {
    regular: Typography.default('regular'),
    semiBold: { ...Typography.default('semiBold'), fontWeight: '800' },
    italic: Typography.default('italic'),
};

/** 「粗线」: thick lines, blocks of plain colour and hard shadows. In dark the lines are light and the shadows coloured. */
export function createBoldSkin(theme: Theme): ThemeSkin {
    const { colors } = theme;
    const line = colors.text.primary;
    const accent = colors.button.primary.background;
    const cast = boldCastColor(theme);
    const castOf = (id: ThemeSkinSectionId) => (theme.dark ? BLOCKS[id] : INK);
    const strong = Typography.default('semiBold');
    const accentFills = { hovered: '#FFE27A', pressed: '#F2C01E' } as const;
    const section = (id: ThemeSkinSectionId): ThemeSkinSection => ({
        color: BLOCKS[id],
        titleColor: INK,
        title: { fontSize: 14, lineHeight: 18 },
        titleBox: {
            alignSelf: 'flex-end',
            height: TITLE_HEIGHT - 3,
            paddingHorizontal: 12,
            backgroundColor: BLOCKS[id],
            ...lineAround(LINE, line),
            borderBottomWidth: 0,
            borderTopLeftRadius: RADIUS,
            borderTopRightRadius: RADIUS,
        },
    });
    const group = (id: 'needsYou' | 'working' | 'idle'): ThemeSkinGroup => ({
        around: { marginRight: SHADOW, marginBottom: 16 },
        rows: {
            backgroundColor: colors.surface.base,
            ...lineAround(LINE, line),
            borderTopRightRadius: RADIUS,
            borderBottomRightRadius: RADIUS,
            borderBottomLeftRadius: RADIUS,
            boxShadow: shadow(castOf(id)),
        },
        rowsPhone: null,
        rowsFolded: { borderRightWidth: 0, borderBottomWidth: 0, borderLeftWidth: 0, boxShadow: 'none' },
    });
    const tile: ThemeSkinTile = {
        size: 34,
        logoSize: 17,
        box: { borderRadius: RADIUS, ...lineAround(LINE, INK) },
        logoColor: INK,
        ring: null,
    };
    const row: ThemeSkinGroupRow = {
        twoLines: true,
        lead: tile,
        mark: null,
        reason: null,
        space: { marginHorizontal: 0, borderRadius: 0 },
        spaceBetween: { borderTopWidth: LINE, borderTopColor: line },
        box: { minHeight: 48, paddingHorizontal: 11, borderRadius: 0 },
        boxPhone: { minHeight: 58 },
        title: { fontSize: 15, ...strong },
        second: { color: colors.text.secondary },
        meta: { color: line, ...strong },
    };

    return {
        id: 'bold',
        fonts: FONTS,
        dotFont: null,
        fontSizeStep: null,
        spinner: null,
        corners: 'square',
        pixelArt: false,
        iconStroke: 2.4,
        button: { borderRadius: RADIUS, ...lineAround(LINE, line), boxShadow: shadow(cast) },
        ground: { backgroundColor: colors.background.canvas, ...(theme.dark ? null : tiled(DOTS, 18)) },
        sidebar: {
            masthead: null,
            newSession: {
                row: {
                    height: 46,
                    marginTop: 2,
                    marginRight: EDGE_RIGHT,
                    marginBottom: 14,
                    marginLeft: EDGE_LEFT,
                    paddingLeft: 14,
                    paddingRight: 14,
                    borderRadius: RADIUS,
                    backgroundColor: accent,
                    ...lineAround(LINE, line),
                    boxShadow: shadow(cast),
                },
                color: INK,
                label: { fontSize: 16, color: INK },
                shortcut: { color: INK, ...strong },
                fills: accentFills,
            },
            foot: {
                marginTop: 4,
                marginRight: EDGE_RIGHT,
                marginBottom: 16,
                marginLeft: EDGE_LEFT,
                borderRadius: RADIUS,
                backgroundColor: colors.surface.base,
                ...lineAround(LINE, line),
            },
        },
        sessionList: {
            // The room for the shadows is inside: the list cuts off what stands out of it.
            inset: { marginLeft: EDGE_LEFT, marginRight: EDGE_RIGHT - SHADOW },
            insetPhone: { marginLeft: 14, marginRight: 14 - SHADOW },
            sections: { needsYou: section('needsYou'), working: section('working'), idle: section('idle'), projects: section('projects') },
            groups: { needsYou: group('needsYou'), working: group('working'), idle: group('idle') },
            rows: {
                needsYou: {
                    ...row,
                    reason: {
                        box: { paddingHorizontal: 9, paddingVertical: 1, borderRadius: 3, backgroundColor: BLOCKS.needsYou, ...lineAround(2, INK) },
                        text: { color: INK, ...strong },
                    },
                    box: { ...row.box, minHeight: 56 },
                    boxPhone: { minHeight: 64 },
                },
                working: row,
                idle: {
                    ...row,
                    twoLines: false,
                    lead: { ...tile, size: 24, logoSize: 12, box: { borderRadius: 3, ...lineAround(2, INK) } },
                    box: { ...row.box, minHeight: 36 },
                    title: strong,
                },
            },
            explorer: {
                titleLine: null,
                titleLinePhone: null,
                // Each cell brings the shadow at its side only, or it would lie on the next one.
                cell: {
                    marginRight: SHADOW,
                    borderLeftWidth: LINE,
                    borderRightWidth: LINE,
                    borderColor: line,
                    backgroundColor: colors.surface.base,
                    boxShadow: `${SHADOW}px 0 0 ${castOf('projects')}`,
                },
                // Of a whole height with its line: the list places the next row by whole px.
                firstCell: { minHeight: MOUSE_ROW_HEIGHT + Math.ceil(LINE), borderTopWidth: LINE, borderTopRightRadius: RADIUS },
                lastCell: { borderBottomWidth: LINE, borderBottomRightRadius: RADIUS, borderBottomLeftRadius: RADIUS, boxShadow: shadow(castOf('projects')) },
                row: { marginHorizontal: 0, borderRadius: 0 },
                rowMargin: 0,
                rowForMouse: { minHeight: MOUSE_ROW_HEIGHT },
                rowTitle: strong,
                rowLeader: null,
                rowMeta: { color: line, ...strong },
                sessionSpace: { marginRight: 0, borderRadius: 0 },
                session: { borderRadius: 0 },
                sessionForMouse: { compact: { height: 44 }, minimal: { height: MOUSE_ROW_HEIGHT } },
                sessionStatus: { lineHeight: 14 },
            },
            header: { minHeight: TITLE_HEIGHT, marginTop: 0, marginLeft: 0, marginRight: SHADOW, paddingLeft: 0, paddingRight: 0 },
            headerPhone: { minHeight: 40 },
            headerEnd: {},
            headerCount: {},
            hovered: null,
            selected: theme.dark
                ? { fill: { backgroundColor: accent, borderColor: accent }, ink: INK, pointer: null }
                : { fill: { backgroundColor: INK, borderColor: INK }, ink: '#FFFFFF', pointer: null },
            footRow: { marginHorizontal: 0, borderRadius: 0 },
        },
        window: {
            page: {
                space: {
                    marginTop: 14,
                    marginRight: 20,
                    marginBottom: 20,
                    marginLeft: 6,
                    borderRadius: RADIUS,
                    ...lineAround(PAGE_LINE, line),
                    boxShadow: shadow(cast, 7),
                },
                frame: null,
                barHeight: 58,
                bar: { paddingLeft: 18, paddingRight: 12, borderBottomWidth: PAGE_LINE, borderBottomColor: line, backgroundColor: colors.surface.base },
                barLine: null,
                barStart: null,
                barName: null,
                barEnd: null,
                barTitle: { fontSize: 20, lineHeight: 28, ...strong },
                sessionBar: {
                    tile: { ...tile, size: 32 },
                    label: {
                        box: { height: 26, paddingHorizontal: 9, borderRadius: 3, backgroundColor: '#FFFFFF', ...lineAround(2, INK) },
                        text: { fontSize: 13, color: INK, ...strong },
                    },
                    ground: { bar: { backgroundColor: accent }, title: INK, buttons: INK, fills: accentFills },
                },
                sessionRail: { box: { backgroundColor: colors.surface.base, borderLeftWidth: PAGE_LINE, borderLeftColor: line }, ground: null },
            },
            keyBar: null,
        },
        terminal: {
            page: { paddingTop: 16, paddingRight: 10, paddingBottom: 14, paddingLeft: 20 },
            lineHeight: 1.2,
        },
    };
}
