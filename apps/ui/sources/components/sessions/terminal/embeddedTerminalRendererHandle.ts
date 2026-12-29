/** How a paste on request ended. A picture that could not be uploaded has already said so and counts as pasted. */
export type TerminalPasteOutcome = 'pasted' | 'empty' | 'refused' | 'not_connected';

export type EmbeddedTerminalRendererHandle = Readonly<{
    write: (data: string) => void;
    /** Erases the screen; the program's modes stay. */
    clear: () => void;
    /** A new stream: screen and modes as fresh as a new view's. */
    reset: () => void;
    focus: () => void;
    /** Pastes what this device's clipboard holds, unchanged and as one paste. */
    pasteFromClipboard: () => Promise<TerminalPasteOutcome>;
}>;
