import { plainTextOf, readStyledLines, type StyledText } from '@/integrations/terminalHost/styledText';

/**
 * Reads Codex's `--no-alt-screen` terminal output from a colour-preserving tmux capture (`capture-pane -e`;
 * Codex 0.167–0.180). The composer starts with `›` (`\u203a`), or `»` (`\u00bb`) with the reasoning effort ultra. Only while
 * nothing is typed there, Codex shows words of its own in it, dim ("Ask Codex to do anything"); the colours of both go by
 * the terminal's and tell nothing. Choosers/approvals (`› 1. ...`) fail closed as `'unknown'`.
 */

export type CodexInputBox = 'empty' | 'draft' | 'unknown';

type ScreenLine = Readonly<{ pieces: readonly StyledText[]; plain: string }>;

const readLines = (screen: string): ScreenLine[] => (
  readStyledLines(screen).map((pieces) => ({ pieces, plain: plainTextOf(pieces) }))
);

const NUMBERED_CHOOSER_OPTION = /^(?:›\s*)?\d+\.\s+\S/;
const SLASH_PICKER_ROW = /^\s*\/[a-z0-9_-]+\s{2,}\S/i;

/**
 * What codex (0.172.0–0.180.0) shows in place of its input box while another one has the conversation open, under
 * "🔒 This conversation is open in another app"; there `r` tries again and `f` goes on in a copy. A narrow terminal wraps it.
 */
const OPEN_ELSEWHERE_NOTICE = /Close\s+it\s+there\s+and\s+press\s+R\s+to\s+continue\s+here\b/;

/**
 * The last line that begins with the marker of the input box or the one before a message of the conversation; -1 without
 * one. These two stand at the very left; the text of answers and the further lines of a draft are indented.
 */
function findLastMarker(lines: readonly ScreenLine[]): number {
  let index = lines.length - 1;
  while (index >= 0 && !/^[›»](?:\s|$)/.test(lines[index]!.plain)) index -= 1;
  return index;
}

/** The notice stands under the conversation and is dim. Above an input box, or in a draft (never dim), its words are quoted. */
const isNoticeBelow = (lines: readonly ScreenLine[], index: number): boolean => OPEN_ELSEWHERE_NOTICE.test(
  lines.slice(index + 1).flatMap(({ pieces }) => pieces).filter(({ style }) => style.dim).map(({ text }) => text).join(' '),
);

function readHolder(lines: readonly ScreenLine[], lastMarker: number): 'here' | 'elsewhere' | null {
  if (isNoticeBelow(lines, lastMarker)) return 'elsewhere';
  // Codex draws the marker before a message dim, and the one of an input box that takes text, or of a choice, not.
  return lastMarker >= 0 && !lines[lastMarker]!.pieces[0]!.style.dim ? 'here' : null;
}

/** The line of the input box's marker; -1 while Codex shows no input box that takes text. */
function findComposerStart(lines: readonly ScreenLine[]): number {
  const index = findLastMarker(lines);
  if (readHolder(lines, index) !== 'here') return -1;
  // Numbered approval / chooser cursor (`› 1. Yes`) is a dialog, not an idle composer.
  return NUMBERED_CHOOSER_OPTION.test(lines[index]!.plain) ? -1 : index;
}

export function readCodexInputBox(screen: string): CodexInputBox {
  const lines = readLines(screen);
  const promptIndex = findComposerStart(lines);
  if (promptIndex < 0) return 'unknown';

  // Fail closed when a numbered chooser or `/slash` completion menu sits below the prompt.
  const isMenuShown = lines.slice(promptIndex + 1).some(({ plain }) => (
    NUMBERED_CHOOSER_OPTION.test(plain.trim()) || SLASH_PICKER_ROW.test(plain)
  ));
  if (isMenuShown) return 'unknown';

  const [marker, ...rest] = lines[promptIndex]!.pieces;
  const words = [{ ...marker!, text: marker!.text.slice(1) }, ...rest].filter(({ text }) => text.trim() !== '');
  // An empty box shows Codex's words. With nothing there, an indented line right below belongs to a draft that begins with an empty one.
  if (words.length === 0) return /^ {2}.*\S/.test(lines[promptIndex + 1]?.plain ?? '') ? 'draft' : 'unknown';
  return words.every(({ style }) => style.dim) ? 'empty' : 'draft';
}

/**
 * Which Codex has the conversation open to write to it: this one, which then shows an input box in it or asks something, or
 * another one, which this one then says. Null when the screen tells neither: `esc` and `^t` hide the notice as well.
 */
export function readCodexConversationHolder(screen: string): 'here' | 'elsewhere' | null {
  const lines = readLines(screen);
  return readHolder(lines, findLastMarker(lines));
}

/** Where a chooser's cursor is: `› 1. Trust and continue`; the sign-in menu draws it as `>`. */
const CHOOSER_CURSOR_LINE = /^[›>]\s*\d+\.\s+\S/;
const SIGN_IN_OPTION = /^(?:[›>]\s*)?\d+\.\s+Sign in with ChatGPT\b/i;

/**
 * What Codex asks before its main screen: `sign_in`, or another `question` (whether to trust the folder, an update).
 * Null on the main screen and for a screen without a chooser. Only for a Codex that is starting: its approvals
 * during a turn are choosers too.
 */
export function readCodexStartupPrompt(screen: string): 'sign_in' | 'question' | null {
  if (readCodexInputBox(screen) !== 'unknown') return null;
  const lines = readLines(screen).map(({ plain }) => plain.trim());
  if (!lines.some((line) => CHOOSER_CURSOR_LINE.test(line))) return null;
  return lines.some((line) => SIGN_IN_OPTION.test(line)) ? 'sign_in' : 'question';
}

/** A turn's status line, `• Working (3s • esc to interrupt)`; a narrow terminal cuts its end. */
const TURN_STATUS_LINE = /^[•◦]\s.*\(\d[\dhms ]*\s•\s/;

/**
 * Whether Codex shows a turn the user could interrupt: in its status line or, while it writes the answer and that line
 * is gone, under its input box.
 */
export function isCodexTurnShown(screen: string): boolean {
  const lines = readLines(screen);
  const inputBox = findComposerStart(lines);
  return lines.some(({ plain }, index) => (
    TURN_STATUS_LINE.test(plain.trim()) || (inputBox >= 0 && index > inputBox && /\besc to interrupt\b/i.test(plain))
  ));
}
