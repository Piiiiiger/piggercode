/**
 * Reads Codex's `--no-alt-screen` terminal output from a colour-preserving tmux capture (`capture-pane -e`;
 * Codex 0.167–0.172). The composer starts with `›` (`\u203a`); an empty composer renders either nothing or
 * a dim/grey placeholder ("Ask Codex to do anything", SGR `2` / `90`), whereas any typed draft renders in
 * normal foreground colour. Choosers/approvals (`› 1. ...`) fail closed as `'unknown'`.
 */

// eslint-disable-next-line no-control-regex
const SGR = /\u001b\[([0-9;]*)m/g;
// eslint-disable-next-line no-control-regex
const ANY_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const stripEscapes = (text: string): string => text.replace(ANY_ESCAPE, '');

type Style = { dim: boolean; foreground: string | null };

function applySgr(style: Style, params: string): void {
  const codes = params === '' ? [0] : params.split(';').map((code) => Number(code));
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index]!;
    if (code === 0) {
      style.dim = false;
      style.foreground = null;
    } else if (code === 2) {
      style.dim = true;
    } else if (code === 22) {
      style.dim = false;
    } else if (code === 39) {
      style.foreground = null;
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
      style.foreground = String(code);
    } else if (code === 38) {
      if (codes[index + 1] === 5) {
        style.foreground = `38;5;${codes[index + 2]}`;
        index += 2;
      } else if (codes[index + 1] === 2) {
        style.foreground = 'rgb';
        index += 4;
      }
    }
  }
}

function isGrey(style: Style): boolean {
  if (style.dim || style.foreground === '90' || style.foreground === '38;5;8') return true;
  const ramp = /^38;5;(\d+)$/.exec(style.foreground ?? '');
  return ramp !== null && Number(ramp[1]) >= 232;
}

function hasNonGreyText(rawLine: string): boolean {
  const style: Style = { dim: false, foreground: null };
  let found = false;
  let last = 0;
  const check = (text: string): void => {
    if (text.trim() !== '' && !isGrey(style)) found = true;
  };
  for (const match of rawLine.matchAll(SGR)) {
    check(stripEscapes(rawLine.slice(last, match.index)));
    applySgr(style, match[1] ?? '');
    last = match.index + match[0].length;
  }
  check(stripEscapes(rawLine.slice(last)));
  return found;
}

export type CodexInputBox = 'empty' | 'draft' | 'unknown';

const CODEX_FOOTER_LINE = /(?:\b\d+%\s+(?:context\s+)?left\b|\?\s+for\s+shortcuts|\bshift\+tab\b|\bmodel:\s|\b(?:Ctx|Context)\s+[━─]{4,}\s+\d+%)/i;
const CUSTOM_STATUSLINE_BAR = /\b(?:Ctx|Context)\s+[━─]{4,}\s+\d+%/;
const NUMBERED_CHOOSER_OPTION = /^(?:›\s*)?\d+\.\s+\S/;
const SLASH_PICKER_ROW = /^\s*\/[a-z0-9_-]+\s{2,}\S/i;

function findComposerStart(plainLines: readonly string[]): number {
  let lastNonEmpty = plainLines.length - 1;
  while (lastNonEmpty >= 0 && plainLines[lastNonEmpty]!.trim() === '') {
    lastNonEmpty -= 1;
  }
  if (lastNonEmpty < 0) return -1;

  // Search only near the bottom of the visible pane where the active composer lives.
  const minLine = Math.max(0, lastNonEmpty - 14);
  for (let index = lastNonEmpty; index >= minLine; index -= 1) {
    const trimmed = plainLines[index]!.trimStart();
    if (!/^›(?:\s|$)/.test(trimmed)) continue;
    // Numbered approval / chooser cursor (`› 1. Yes`) is a dialog, not an idle composer.
    if (NUMBERED_CHOOSER_OPTION.test(trimmed)) return -1;
    return index;
  }
  return -1;
}

export function readCodexInputBox(screen: string): CodexInputBox {
  const rawLines = screen.split('\n');
  const plainLines = rawLines.map(stripEscapes);
  const promptIndex = findComposerStart(plainLines);
  if (promptIndex < 0) return 'unknown';

  // Fail closed when a numbered chooser or `/slash` completion menu sits below the prompt.
  for (let index = promptIndex + 1; index < plainLines.length; index += 1) {
    const trimmed = plainLines[index]!.trim();
    if (!trimmed) continue;
    if (NUMBERED_CHOOSER_OPTION.test(trimmed) || SLASH_PICKER_ROW.test(plainLines[index]!)) {
      return 'unknown';
    }
  }

  // Strip the leading `›` prompt marker while preserving SGR sequences before the text.
  const firstRawWithoutPrompt = rawLines[promptIndex]!.replace(/^(\s*(?:\u001b\[[0-9;]*m)*)›/, '$1');
  if (hasNonGreyText(firstRawWithoutPrompt)) return 'draft';

  // Inspect continuation lines between the prompt and the status footer.
  for (let index = promptIndex + 1; index < rawLines.length; index += 1) {
    const plain = plainLines[index]!.trim();
    if (!plain) continue;
    if (CUSTOM_STATUSLINE_BAR.test(plain)) break;
    if (CODEX_FOOTER_LINE.test(plain) && !hasNonGreyText(rawLines[index]!)) break;
    if (CODEX_FOOTER_LINE.test(plain)) continue;
    if (hasNonGreyText(rawLines[index]!)) return 'draft';
  }

  return 'empty';
}

export function isCodexScreenStarted(screen: string): boolean {
  const plain = stripEscapes(screen);
  if (/OpenAI Codex/i.test(plain)) return true;
  return readCodexInputBox(screen) !== 'unknown';
}

const CODEX_LIMIT_LINE = /(?:you(?:'ve| have)\s+(?:hit|reached)\s+your\s+(?:codex\s+)?usage\s+limit|usage[_\s]+limit[_\s]+(?:reached|exceeded)|rate\s+limit\s+(?:reached|exceeded)|limit_reached"\s*:\s*true)/i;

export function readCodexLimitNotices(screen: string): string[] {
  const rawLines = screen.split('\n');
  const plainLines = rawLines.map((line) => stripEscapes(line).trim());
  const promptIndex = findComposerStart(rawLines.map(stripEscapes));
  const end = promptIndex >= 0 ? promptIndex : plainLines.length;
  const notices: string[] = [];
  for (let index = 0; index < end; index += 1) {
    const line = plainLines[index]!;
    if (!line || !CODEX_LIMIT_LINE.test(line)) continue;
    const next = index + 1 < end ? plainLines[index + 1]! : '';
    const combined = next && /(?:try again|resets?\s+(?:in|at))/i.test(next) ? `${line}\n${next}` : line;
    notices.push(combined);
  }
  return notices;
}
