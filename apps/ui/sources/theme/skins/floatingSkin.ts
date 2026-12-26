import { Platform } from 'react-native';

import { Typography } from '@/constants/Typography';
import type { Theme } from '@/theme';

import { fadingRing, lineAround, painted } from './skinStyles';
import type { ThemeSkin, ThemeSkinGroup, ThemeSkinGroupRow, ThemeSkinSection, ThemeSkinTile } from './themeSkin';

/** A light in a room: where its middle is and how far it reaches, in shares of the room, and its colour. */
function light(place: string, rgb: string, reach: number): string {
    return `radial-gradient(${place}, rgb(${rgb}) 0%, rgba(${rgb},0) ${reach}%)`;
}

/** The room and the glass in it. These colours are the skin's own: nothing outside it is drawn in them. */
const ROOMS = {
    dark: {
        wall: '#2C181F',
        lights: [
            light('58% 66% at -4% -8%', '168,72,92', 72),
            light('54% 62% at 20% 112%', '138,74,47', 72),
            light('60% 70% at 106% 108%', '90,58,114', 70),
            light('50% 36% at 78% -14%', '125,70,54', 74),
        ].join(', '),
        card: 'rgba(255,255,255,0.075)',
        cardLine: 'rgba(255,255,255,0.11)',
        hovered: 'rgba(255,255,255,0.07)',
        selected: 'rgba(255,255,255,0.17)',
        call: 'linear-gradient(100deg, rgba(255,128,152,0.38), rgba(255,150,140,0.17))',
        callLine: 'rgba(255,170,185,0.44)',
        folder: '#FFBFA0',
        ring: '255,183,195',
        buttonEnd: '255,195,154',
        buttonHovered: '#FFCDD6',
        pageLine: 'rgba(255,255,255,0.12)',
        shadow: '0 22px 60px rgba(0,0,0,0.5), 0 2px 8px rgba(0,0,0,0.35)',
        buttonShadow: '0 6px 18px rgba(0,0,0,0.22)',
    },
    light: {
        wall: '#FDEEE9',
        lights: [
            light('58% 66% at -4% -8%', '255,179,191', 72),
            light('54% 62% at 20% 112%', '255,207,159', 72),
            light('60% 70% at 106% 108%', '217,194,245', 70),
            light('50% 36% at 78% -14%', '255,210,191', 74),
        ].join(', '),
        card: 'rgba(255,255,255,0.55)',
        cardLine: 'rgba(255,255,255,0.85)',
        hovered: 'rgba(255,255,255,0.55)',
        selected: '#FFFFFF',
        call: 'linear-gradient(100deg, rgb(255,255,255), rgba(255,255,255,0.62))',
        callLine: '#FF9FB2',
        folder: '#B8573A',
        ring: '224,86,122',
        buttonEnd: '255,185,138',
        buttonHovered: '#FFB4C2',
        pageLine: 'rgba(120,50,60,0.12)',
        shadow: '0 20px 50px rgba(120,50,60,0.28), 0 2px 8px rgba(120,50,60,0.16)',
        buttonShadow: '0 6px 18px rgba(120,50,60,0.20)',
    },
} as const;

/** The pane with the terminal, in both modes. */
const SCREEN = {
    bar: '#231A1F',
    title: '#FBF1F2',
    quiet: '#D9C5CA',
    label: 'rgba(255,255,255,0.09)',
    line: 'rgba(255,255,255,0.10)',
    hovered: '#33272D',
    pressed: '#42323A',
} as const;

const TITLE_HEIGHT = 30;
const CARD_RADIUS = 14;
const ROW_RADIUS = 10;
const PAGE_RADIUS = 16;
/** The room between a card's edge and the rows in it, its line included. */
const CARD_PADDING = 4;
const LINE = 1;
const EDGE_LEFT = 12;
const EDGE_RIGHT = 8;

/** 「悬浮」: a coloured room with light from its corners, and everything in it on panes of glass that float before it. */
export function createFloatingSkin(theme: Theme): ThemeSkin {
    const { colors } = theme;
    const room = theme.dark ? ROOMS.dark : ROOMS.light;
    const { primary } = colors.button;
    const card = { borderRadius: CARD_RADIUS, backgroundColor: room.card, ...lineAround(LINE, room.cardLine) } as const;
    const inner = CARD_PADDING - LINE;
    const quiet = colors.text.secondary;
    const section = (titleColor: string, color: string = titleColor): ThemeSkinSection => ({ color, titleColor, title: {}, titleBox: {} });
    const cardGroup: ThemeSkinGroup = {
        around: { marginBottom: 6 },
        rows: { ...card, paddingTop: inner, paddingRight: inner, paddingBottom: inner, paddingLeft: inner },
        rowsPhone: null,
        rowsFolded: { display: 'none' },
    };
    const tile: ThemeSkinTile = {
        size: 32,
        logoSize: 17,
        box: { borderRadius: 16 },
        logoColor: null,
        // iOS has no ring to turn around it.
        ring: Platform.OS === 'ios' ? null : { color: `rgb(${room.ring})`, style: fadingRing(room.ring, 2.5) },
    };
    const row: ThemeSkinGroupRow = {
        twoLines: true,
        lead: tile,
        mark: null,
        reason: null,
        space: { marginHorizontal: 0, borderRadius: ROW_RADIUS },
        spaceBetween: null,
        box: { minHeight: 50, paddingHorizontal: 10, borderRadius: ROW_RADIUS },
        boxPhone: { minHeight: 58 },
        title: { fontSize: 14, ...Typography.default('semiBold') },
        second: { color: quiet },
        meta: { color: quiet },
    };

    return {
        id: 'floating',
        fonts: null,
        dotFont: null,
        fontSizeStep: null,
        spinner: null,
        corners: null,
        pixelArt: false,
        iconStroke: null,
        button: null,
        ground: { backgroundColor: room.wall, ...painted(room.lights) },
        sidebar: {
            masthead: null,
            newSession: {
                row: {
                    height: 42,
                    marginTop: 0,
                    marginRight: EDGE_RIGHT,
                    marginBottom: 10,
                    marginLeft: EDGE_LEFT,
                    paddingLeft: 14,
                    paddingRight: 14,
                    borderRadius: 13,
                    backgroundColor: primary.background,
                    boxShadow: room.buttonShadow,
                    ...painted(`linear-gradient(100deg, rgba(${room.buttonEnd},0), rgb(${room.buttonEnd}))`),
                },
                color: primary.tint,
                label: { fontSize: 14, color: primary.tint },
                shortcut: { color: primary.tint },
                fills: { hovered: room.buttonHovered, pressed: room.buttonHovered },
            },
            foot: { ...card, marginRight: EDGE_RIGHT, marginBottom: 8, marginLeft: EDGE_LEFT, borderRadius: 13 },
        },
        sessionList: {
            inset: { marginLeft: EDGE_LEFT, marginRight: EDGE_RIGHT },
            insetPhone: { marginLeft: 12, marginRight: 12 },
            sections: {
                needsYou: section(colors.text.link),
                working: section(quiet),
                idle: section(quiet),
                projects: section(quiet, room.folder),
            },
            groups: {
                // Each of its rows is a card of its own.
                needsYou: { around: { marginBottom: 6 }, rows: {}, rowsPhone: null, rowsFolded: {} },
                working: cardGroup,
                idle: cardGroup,
            },
            rows: {
                needsYou: {
                    ...row,
                    reason: {
                        box: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 99, backgroundColor: primary.background },
                        text: { color: primary.tint, ...Typography.default('semiBold') },
                    },
                    space: { marginHorizontal: 0, borderRadius: CARD_RADIUS },
                    spaceBetween: { marginTop: 6 },
                    box: {
                        minHeight: 58,
                        paddingHorizontal: 10,
                        borderRadius: CARD_RADIUS,
                        boxShadow: `inset 0 0 0 ${LINE}px ${room.callLine}`,
                        ...painted(room.call),
                    },
                    boxPhone: { minHeight: 64 },
                },
                working: row,
                idle: {
                    ...row,
                    twoLines: false,
                    lead: { ...tile, size: 22, logoSize: 12, box: { borderRadius: 11 } },
                    box: { minHeight: 36, paddingHorizontal: 10, borderRadius: ROW_RADIUS },
                    title: {},
                },
            },
            explorer: {
                titleLine: null,
                titleLinePhone: null,
                cell: { borderLeftWidth: LINE, borderRightWidth: LINE, borderColor: room.cardLine, backgroundColor: room.card },
                firstCell: { paddingTop: inner, borderTopWidth: LINE, borderTopLeftRadius: CARD_RADIUS, borderTopRightRadius: CARD_RADIUS },
                lastCell: { paddingBottom: inner, borderBottomWidth: LINE, borderBottomLeftRadius: CARD_RADIUS, borderBottomRightRadius: CARD_RADIUS },
                row: { marginHorizontal: inner, borderRadius: ROW_RADIUS },
                rowMargin: inner,
                rowForMouse: { minHeight: 32 },
                rowTitle: null,
                rowLeader: null,
                rowMeta: null,
                sessionSpace: { marginRight: inner, borderRadius: ROW_RADIUS },
                session: { borderRadius: ROW_RADIUS },
                sessionForMouse: { compact: { height: 46 }, minimal: { height: 32 } },
                sessionStatus: { lineHeight: 14 },
            },
            header: { minHeight: TITLE_HEIGHT, marginTop: 0, marginHorizontal: 0, paddingHorizontal: 8 },
            headerPhone: { minHeight: 40 },
            headerEnd: {},
            headerCount: {},
            hovered: { backgroundColor: room.hovered },
            selected: {
                fill: {
                    backgroundColor: room.selected,
                    borderColor: 'transparent',
                    boxShadow: `inset 0 0 0 ${LINE}px ${room.cardLine}`,
                    ...painted('none'),
                },
                ink: null,
                pointer: null,
            },
            footRow: { marginHorizontal: 0, borderRadius: ROW_RADIUS },
        },
        window: {
            page: {
                space: { marginTop: 10, marginRight: 10, marginBottom: 10, marginLeft: 6, borderLeftWidth: 0, borderRadius: PAGE_RADIUS, boxShadow: room.shadow },
                frame: {
                    position: 'absolute',
                    top: 0,
                    right: 0,
                    bottom: 0,
                    left: 0,
                    borderRadius: PAGE_RADIUS,
                    ...lineAround(LINE, room.pageLine),
                },
                barHeight: 56,
                bar: { paddingLeft: 20, paddingRight: 14, borderBottomColor: colors.border.default, backgroundColor: colors.surface.base },
                barLine: null,
                barStart: null,
                barName: null,
                barEnd: null,
                barTitle: { fontSize: 16, lineHeight: 22 },
                sessionBar: {
                    tile: { ...tile, ring: null },
                    label: {
                        box: { height: 24, paddingHorizontal: 11, borderRadius: 99, backgroundColor: SCREEN.label },
                        text: { fontSize: 12, color: SCREEN.quiet },
                    },
                    // The terminal under it is dark in both modes, and the bar is a part of it.
                    ground: theme.dark ? null : {
                        bar: { backgroundColor: SCREEN.bar, borderBottomColor: SCREEN.line },
                        title: SCREEN.title,
                        buttons: SCREEN.quiet,
                        fills: { hovered: SCREEN.hovered, pressed: SCREEN.pressed },
                    },
                },
                sessionRail: {
                    box: { backgroundColor: colors.terminalScreen.background },
                    ground: theme.dark ? null : {
                        active: SCREEN.title,
                        buttons: SCREEN.quiet,
                        fills: { hovered: SCREEN.hovered, pressed: SCREEN.pressed },
                    },
                },
            },
            keyBar: null,
        },
        terminal: {
            page: { paddingTop: 18, paddingRight: 12, paddingBottom: 14, paddingLeft: 24 },
            lineHeight: 1.25,
        },
    };
}
