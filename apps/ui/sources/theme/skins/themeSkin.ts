import type { TextStyle, ViewStyle } from 'react-native';

import type { LoadingIndicatorStyleId } from '@/sync/domains/settings/registry/local/loadingIndicatorStyleSetting';

import type { ThemeSkinId } from './themeSkinId';

/** The three default faces of `Typography`, set in the skin's own font. Each names weight and slant itself. */
export type ThemeSkinFonts = Readonly<Record<'regular' | 'semiBold' | 'italic', Pick<TextStyle, 'fontFamily' | 'fontWeight' | 'fontStyle'>>>;

/** A font drawn from square dots, which is not one of the app's: its file is loaded when the skin is put to use. */
export type ThemeSkinDotFont = Readonly<{
    family: string;
    /** The font file, as an asset of the app. */
    file: number;
    /** How many dots high a line of its letters is. */
    dots: number;
}>;

/** Words on a label of their own. */
export type ThemeSkinLabel = Readonly<{ box: ViewStyle; text: TextStyle & Readonly<{ color?: string }> }>;

/** What a button is filled with under the pointer and while pressed, where the app's own fills do not suit its ground. */
export type ThemeSkinButtonFills = Readonly<{ hovered: string; pressed: string }>;

/** An agent's logo on a tile in the agent's colour. */
export type ThemeSkinTile = Readonly<{
    size: number;
    logoSize: number;
    box: ViewStyle;
    /** The logo's colour; null keeps the one that goes with the agent's. */
    logoColor: string | null;
    /** The ring that turns around a running session's tile. Null puts the usual mark beside its time. */
    ring: Readonly<{ color: string; style: ViewStyle | null }> | null;
}>;

/** What "in progress" looks like in one place, where that differs from the rest of the app. */
export type ThemeSkinPlaceMark = Readonly<{ styleId: LoadingIndicatorStyleId; size: number }>;

/** The groups above the explorer. */
export type ThemeSkinGroupId = 'needsYou' | 'working' | 'idle';

/** The parts of the session list with a title of their own: the groups and the explorer. */
export type ThemeSkinSectionId = ThemeSkinGroupId | 'projects';

export type ThemeSkinSection = Readonly<{
    /** The section's own colour, for what it draws: a running session's mark, folders. */
    color: string;
    /** The words of its title and the fold mark beside them. */
    titleColor: string;
    title: TextStyle;
    /** Behind the title. */
    titleBox: ViewStyle;
}>;

/** One of the groups: around its title and rows, around its rows, and what is left of that while it is folded. */
export type ThemeSkinGroup = Readonly<{
    around: ViewStyle;
    rows: ViewStyle;
    rowsPhone: ViewStyle | null;
    rowsFolded: ViewStyle;
}>;

/** A session's row in one of the groups. */
export type ThemeSkinGroupRow = Readonly<{
    /** Two lines on a computer too; a phone's rows always have them. */
    twoLines: boolean;
    /**
     * What leads the row: the mark of what the session does, its agent's logo, or nothing. Without the mark in front,
     * the end of the row stands beside both lines, and holds the mark.
     */
    lead: 'mark' | 'none' | ThemeSkinTile;
    /** The room of the mark in front, and the mark of a running session there; null for the usual ones. */
    mark: Readonly<{ slot: ViewStyle; running: ThemeSkinPlaceMark }> | null;
    /** What the session waits for, on a label at the end of the row instead of on its second line. */
    reason: ThemeSkinLabel | null;
    /** Around the row, and over that for every row but the group's first. */
    space: ViewStyle;
    spaceBetween: ViewStyle | null;
    box: ViewStyle;
    boxPhone: ViewStyle | null;
    title: TextStyle;
    second: TextStyle | null;
    /** The project and the time. */
    meta: TextStyle | null;
}>;

/**
 * The explorer. Its rows are cells of a list, so the box around them comes in pieces: around each row, and over that
 * around the first and the last.
 */
export type ThemeSkinExplorer = Readonly<{
    /** A line behind the title; null for none. */
    titleLine: ViewStyle | null;
    titleLinePhone: ViewStyle | null;
    cell: ViewStyle;
    firstCell: ViewStyle | null;
    lastCell: ViewStyle;
    /** A folder or file; its margin moves its icons by as much. */
    row: ViewStyle;
    rowMargin: number;
    /** Where rows need no room for a finger. */
    rowForMouse: ViewStyle;
    rowTitle: TextStyle | null;
    /** From a folder's name to its count; null for none. */
    rowLeader: ViewStyle | null;
    rowMeta: TextStyle | null;
    /** A session. Its row is as wide as the explorer; what is on it stands under its folder's name. */
    sessionSpace: ViewStyle;
    session: ViewStyle;
    /** Its height where rows need no room for a finger, in the two smaller row sizes. */
    sessionForMouse: Readonly<Record<'compact' | 'minimal', ViewStyle>>;
    sessionStatus: TextStyle;
}>;

/** The session list, on the sidebar and on a phone. `…Phone` parts go over the part they are named after. */
export type ThemeSkinSessionList = Readonly<{
    /** The room the list keeps from the edges of the sidebar. */
    inset: ViewStyle;
    insetPhone: ViewStyle;
    sections: Readonly<Record<ThemeSkinSectionId, ThemeSkinSection>>;
    groups: Readonly<Record<ThemeSkinGroupId, ThemeSkinGroup>>;
    rows: Readonly<Record<ThemeSkinGroupId, ThemeSkinGroupRow>>;
    explorer: ThemeSkinExplorer;
    header: ViewStyle;
    headerPhone: ViewStyle;
    /** Behind the buttons at the end of a title. */
    headerEnd: ViewStyle;
    headerCount: TextStyle;
    /** Under the pointer; null keeps the app's own fill. */
    hovered: ViewStyle | null;
    /**
     * The open session: its fill, the one colour of everything on it when the usual ones do not read there, and a
     * pointer drawn over the start of its row.
     */
    selected: Readonly<{ fill: ViewStyle; ink: string | null; pointer: ViewStyle | null }>;
    /** A plain line at the end of the list or of a group. */
    footRow: ViewStyle;
}>;

/** The sidebar around the list. */
export type ThemeSkinSidebar = Readonly<{
    /** The app's name and the day, over everything else; null for none. */
    masthead: Readonly<{ box: ViewStyle; name: TextStyle; day: TextStyle }> | null;
    /** The line it starts with, which begins a session. */
    newSession: Readonly<{ row: ViewStyle; color: string; label: TextStyle; shortcut: TextStyle; fills: ThemeSkinButtonFills }>;
    /** The line it ends with. */
    foot: ViewStyle;
}>;

/** The bar over a session, on top of what every page's bar has. */
export type ThemeSkinSessionBar = Readonly<{
    /** Leads the title with the agent's logo; null leaves that to the user's setting. */
    tile: ThemeSkinTile | null;
    /** Around the project and the account. */
    label: ThemeSkinLabel;
    /** A fill of its own, and what stands on it in the colours that read there; null keeps the page's. */
    ground: Readonly<{ bar: ViewStyle; title: string; buttons: string; fills: ThemeSkinButtonFills }> | null;
}>;

/** The strip of tools beside a session: what it lies on, and the colours of what stands there where the page's do not read. */
export type ThemeSkinSessionRail = Readonly<{
    box: ViewStyle;
    ground: Readonly<{ active: string; buttons: string; fills: ThemeSkinButtonFills }> | null;
}>;

/** The page beside the sidebar, as a surface of its own. */
export type ThemeSkinPage = Readonly<{
    /** The room between the page and what is around it, and the page's own shape. */
    space: ViewStyle;
    /** A line over the edges of the page; null for none. */
    frame: ViewStyle | null;
    barHeight: number;
    bar: ViewStyle;
    /** A line on the bar, behind all else on it; null for none. */
    barLine: ViewStyle | null;
    /** The three pieces of the bar. */
    barStart: ViewStyle | null;
    barName: ViewStyle | null;
    barEnd: ViewStyle | null;
    barTitle: TextStyle;
    /** What the bar of a session has beyond that; null for nothing. */
    sessionBar: ThemeSkinSessionBar | null;
    /** Null leaves the tools beside a session on the page. */
    sessionRail: ThemeSkinSessionRail | null;
}>;

/** The app's window on a computer. */
export type ThemeSkinWindow = Readonly<{
    page: ThemeSkinPage;
    /** A line of keys and status under everything, in the place of the sidebar's first and last row; null keeps those. */
    keyBar: Readonly<{ bar: ViewStyle; key: TextStyle; label: TextStyle }> | null;
}>;

/** A terminal that is the page. */
export type ThemeSkinTerminal = Readonly<{
    /** Its room on a computer. */
    page: ViewStyle;
    /** As a multiple of the font's own line, on a computer. */
    lineHeight: number;
}>;

/**
 * What a component adds to its own styles in the active skin. Everything here is ready to use: one object per theme, so
 * a component appends a part at the end of its style array and its identity changes only with the theme. A part that a
 * skin leaves out changes nothing.
 *
 * A part names the same property as the style it goes over, or the property for one edge: on the web a style array
 * becomes one class in which a repeated property keeps its first place, and on phones the property for one edge wins
 * over the short form. `skinStyles.ts` has the forms that hold on both.
 */
export type ThemeSkin = Readonly<{
    id: ThemeSkinId;
    /** Null keeps the app's own fonts. */
    fonts: ThemeSkinFonts | null;
    /** The file `fonts` needs, where they are drawn from dots; null for fonts that are there already. */
    dotFont: ThemeSkinDotFont | null;
    /**
     * Texts in `fonts` are set in multiples of this many px, and without extra room between letters; null for any size.
     * `ThemeSkinProvider` sets it for a `dotFont`, by the screen the app is on.
     */
    fontSizeStep: number | null;
    /** The mark for "in progress" while the person has chosen none; null keeps the app's default. */
    spinner: LoadingIndicatorStyleId | null;
    /** Square corners everywhere on the web, by one rule of `theme.css`; null keeps each control's own. */
    corners: 'square' | null;
    /** Pictures are drawn from square dots: the pig, the agents' logos on their tiles, icons and marks. */
    pixelArt: boolean;
    /** The stroke of the icons, on their grid of 24; null keeps the app's own. */
    iconStroke: number | null;
    /** Around a button for the main action, over the app's own; null leaves it as it is. */
    button: ViewStyle | null;
    /** What lies under the sidebar and around the page, and on a phone under the list; null is the plain canvas. */
    ground: ViewStyle | null;
    sidebar: ThemeSkinSidebar | null;
    sessionList: ThemeSkinSessionList | null;
    window: ThemeSkinWindow | null;
    terminal: ThemeSkinTerminal | null;
}>;

export const STANDARD_THEME_SKIN: ThemeSkin = Object.freeze({
    id: 'standard',
    fonts: null,
    dotFont: null,
    fontSizeStep: null,
    spinner: null,
    corners: null,
    pixelArt: false,
    iconStroke: null,
    button: null,
    ground: null,
    sidebar: null,
    sessionList: null,
    window: null,
    terminal: null,
});
