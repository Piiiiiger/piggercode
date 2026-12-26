import type { PixelPicture } from './PixelArt';

/** The pig keeps its own colours in every theme: skin, inner ear, snout, nostrils, eyes. */
export const PIG_COLORS = { P: '#FF9FB6', E: '#E0607F', D: '#E8708D', L: '#7D2440', K: '#2A1020' } as const;

export const PIG_FACE: PixelPicture = [
    '.PP..........PP.',
    'PPEP........PEPP',
    'PEEPPPPPPPPPPEEP',
    '.PPPPPPPPPPPPPP.',
    'PPPPPPPPPPPPPPPP',
    'PPPKPPPPPPPPKPPP',
    'PPPKPPPPPPPPKPPP',
    'PPPPPDDDDDDPPPPP',
    'PPPPDDLDDLDDPPPP',
    'PPPPDDLDDLDDPPPP',
    'PPPPPDDDDDDPPPPP',
    '.PPPPPPPPPPPPPP.',
    '..PPPPPPPPPPPP..',
];

const PIG_BODY: PixelPicture = [
    '..........P.P.',
    'P..PPPPPPPPPP.',
    '.P.PPPPPPPPKPP',
    '..PPPPPPPPPPDD',
    '..PPPPPPPPPPDD',
    '..PPPPPPPPPPP.',
];

/** The pig from the side, on its way to the right: its feet under it, then apart. */
export const PIG_STEPS: readonly [PixelPicture, PixelPicture] = [
    [...PIG_BODY, '...PP....PP..', '...P.....P...'],
    [...PIG_BODY, '..PP......PP.', '..P........P.'],
];
/** The dots of a step, across and down. */
export const PIG_STEP_SIZE = { columns: 14, rows: 8 } as const;
