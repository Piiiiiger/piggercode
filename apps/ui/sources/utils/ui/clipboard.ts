import * as Clipboard from 'expo-clipboard';

/** The text on the clipboard, unchanged; null when it may not be read. */
export async function readClipboardText(): Promise<string | null> {
    try {
        return await Clipboard.getStringAsync();
    } catch {
        return null;
    }
}

export async function getClipboardStringTrimmedSafe(): Promise<string> {
    return ((await readClipboardText()) ?? '').trim();
}

export async function setClipboardStringSafe(value: string): Promise<boolean> {
    try {
        const copied = await Clipboard.setStringAsync(value);
        if (!copied) console.warn('Clipboard write was refused by the platform.');
        return copied;
    } catch {
        console.warn('Clipboard write failed.');
        return false;
    }
}
