import { stripTerminalControlSequences } from './controlCapture';

// eslint-disable-next-line no-control-regex
const SGR = /\u001b\[([0-9;]*)m/g;

export type TextStyle = Readonly<{ dim: boolean; foreground: string | null }>;
/** Text in one style, without its escapes. */
export type StyledText = Readonly<{ text: string; style: TextStyle }>;

function applySgr(style: TextStyle, params: string): TextStyle {
  const codes = params === '' ? [0] : params.split(';').map(Number);
  let { dim, foreground } = style;
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index]!;
    if (code === 0) {
      dim = false;
      foreground = null;
    } else if (code === 2) {
      dim = true;
    } else if (code === 22) {
      dim = false;
    } else if (code === 39) {
      foreground = null;
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
      foreground = String(code);
    } else if (code === 38 || code === 48 || code === 58) {
      // The colour of the text, of what is behind it or of its underline, with numbers of its own: `5;n` or `2;r;g;b`.
      const last = index + (codes[index + 1] === 5 ? 2 : codes[index + 1] === 2 ? 4 : 0);
      if (code === 38) foreground = codes.slice(index, last + 1).join(';');
      index = last;
    }
  }
  return { dim, foreground };
}

/**
 * The lines of a screen capture that keeps its styles (`TerminalControlCapture.styledText`), each as its pieces of text in
 * one style. Such a capture gives a style only where it changes, also from one line to the next.
 */
export function readStyledLines(capture: string): Array<readonly StyledText[]> {
  let style: TextStyle = { dim: false, foreground: null };
  return capture.split('\n').map((line) => {
    const pieces: StyledText[] = [];
    let last = 0;
    const add = (part: string): void => {
      const text = stripTerminalControlSequences(part);
      if (text !== '') pieces.push({ text, style });
    };
    for (const match of line.matchAll(SGR)) {
      add(line.slice(last, match.index));
      style = applySgr(style, match[1] ?? '');
      last = match.index + match[0].length;
    }
    add(line.slice(last));
    return pieces;
  });
}

export const plainTextOf = (pieces: readonly StyledText[]): string => pieces.map(({ text }) => text).join('');
