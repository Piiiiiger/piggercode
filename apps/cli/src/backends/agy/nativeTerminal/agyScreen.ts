import { stripTerminalControlSequences } from '@/integrations/terminalHost/controlCapture';
import { plainTextOf, readStyledLines, type TextStyle } from '@/integrations/terminalHost/styledText';

/**
 * What agy's screen shows, read from a tmux capture with its colours kept (`capture-pane -e`; agy 1.5.18). The
 * input box is a line starting with the `>` prompt between two rules of `─`. An EMPTY box shows a grey
 * placeholder ("Auto mode: …") where a typed draft shows in the normal colour, so only the colours tell them
 * apart.
 */

const readPlainLines = (screen: string): string[] => screen.split('\n').map((line) => stripTerminalControlSequences(line).trim());

const isRule = (plainLine: string): boolean => /^─{10,}$/.test(plainLine.trim());

/** Grey, as agy colours a placeholder: bright black (90), faint, or the 256-colour grey ramp. */
function isGrey(style: TextStyle): boolean {
  if (style.dim || style.foreground === '90' || style.foreground === '38;5;8') return true;
  const ramp = /^38;5;(\d+)$/.exec(style.foreground ?? '');
  return ramp !== null && Number(ramp[1]) >= 232;
}

export type AgyInputBox = 'empty' | 'draft' | 'unknown';

/** The input box: the lines between the last two rules, when the first one starts with the `>` prompt. */
function findInputBox(plain: readonly string[]): Readonly<{ top: number; bottom: number }> | null {
  let bottom = -1;
  for (let index = plain.length - 1; index >= 0; index -= 1) {
    if (isRule(plain[index]!)) {
      bottom = index;
      break;
    }
  }
  if (bottom < 1) return null;
  let top = -1;
  for (let index = bottom - 1; index >= 0; index -= 1) {
    if (isRule(plain[index]!)) {
      top = index;
      break;
    }
  }
  if (top < 0 || top === bottom - 1) return null;
  return /^>(\s|$)/.test(plain[top + 1]!) ? { top, bottom } : null;
}

/**
 * Whether agy's input box holds text the user typed. `unknown`: no input box on screen (a dialog or a
 * confirmation covers it, or the screen is not agy's), which is never taken for an empty one.
 */
export function readAgyInputBox(screen: string): AgyInputBox {
  const lines = readStyledLines(screen);
  const box = findInputBox(lines.map(plainTextOf));
  if (!box) return 'unknown';
  // The prompt itself (the first `>`) is not the user's text.
  const [[prompt, ...rest] = [], ...further] = lines.slice(box.top + 1, box.bottom);
  const pieces = [{ ...prompt!, text: prompt!.text.slice(1) }, ...rest, ...further.flat()];
  return pieces.some(({ text, style }) => text.trim() !== '' && !isGrey(style)) ? 'draft' : 'empty';
}

/** The keys agy names under a list of answers (agy 1.6.3). */
const LIST_KEYS = /^↑\/↓ Navigate · enter Confirm\b/;

/**
 * Whether the screen shows a list of answers with one marked by `>`: before its main screen agy asks that way, such as
 * whether to trust the folder. Later a list looks the same and is one the user opened.
 */
export function hasAgyStartupQuestion(screen: string): boolean {
  const plain = readPlainLines(screen);
  const marked = plain.findIndex((line) => /^>\s+\S/.test(line));
  return marked >= 0 && plain.slice(marked + 1).some((line) => LIST_KEYS.test(line));
}

/**
 * agy's words for a used-up quota, without their spaces: a narrow terminal breaks the line anywhere. Since agy 1.6.1 a
 * refused turn says "You've reached your Google AI Pro quota limit. Resets 5:34 AM.", with or without the plan and the
 * time. Before that, in a reopened conversation and over ACP it says what the service answered, such as "Individual
 * quota reached. … Resets in 3h12m0s.".
 */
const LIMIT_WORDS = /^⚠(?:You'vereachedyour.*quotalimit\.|[^.]*(?:quota|usagelimit)reached|Youhaveexhaustedyour(?:quota|capacity)onthismodel)/i;
/**
 * The end of the refusal's own id, which is all a narrow terminal keeps on the notice's last line: the same when the
 * conversation is opened again, another one for the next refusal.
 */
const REFUSAL_ID = /(?:^|-)([0-9a-f]{12}-\d+)/i;
const UP_TO_RESET_TIME = /^.*?Resetsin(?:\d+[dhms])+/i;

/**
 * Which refusals the notices above the input box tell of (a draft or the box's own text is the user's, not agy's), each
 * by agy's `Error ID`, so one that stays on screen, is wrapped anew or comes back worded differently is the same one. A
 * notice without an id counts by its words when it says when the quota resets. On a low terminal, such as the 24 lines
 * of one nobody opened, the menu leaves only the id of the notice it is about.
 */
export function readAgyLimitNotices(screen: string): string[] {
  const plain = readPlainLines(screen);
  const box = findInputBox(plain);
  const above = box ? plain.slice(0, box.top) : plain;
  const refusals = above.flatMap((line, index) => {
    if (!line.startsWith('⚠')) return [];
    // Its own lines only: up to an empty one, a rule or the next notice.
    const after = above.slice(index + 1);
    const end = after.findIndex((next) => next === '' || isRule(next) || next.startsWith('⚠'));
    const notice = [line, ...(end < 0 ? after : after.slice(0, end))].join('').replace(/\s+/g, '');
    if (!LIMIT_WORDS.test(notice)) return [];
    const refusal = REFUSAL_ID.exec(notice)?.[1] ?? UP_TO_RESET_TIME.exec(notice)?.[0];
    return refusal ? [refusal] : [];
  });
  const lastLine = above.filter((line) => line !== '').at(-1);
  const underMenu = lastLine !== undefined && hasAgyLimitMenu(screen) ? REFUSAL_ID.exec(lastLine)?.[1] : undefined;
  return [...new Set(underMenu ? [...refusals, underMenu] : refusals)];
}

/** Whether `text` is agy's notice of a used-up quota and nothing else, as agy answers a refused turn over ACP. */
export function isAgyLimitNotice(text: string): boolean {
  const notice = text.trim();
  return !notice.includes('\n') && LIMIT_WORDS.test(notice.replace(/\s+/g, ''));
}

/**
 * Whether the menu agy 1.6.1 and later opens under its notice is still open. The input box above it shows as empty, but
 * what is typed goes to the menu, whose first answer can be buying a larger plan.
 */
export function hasAgyLimitMenu(screen: string): boolean {
  const plain = readPlainLines(screen);
  const box = findInputBox(plain);
  return box !== null && plain.slice(box.bottom + 1).some((line) => line.startsWith('Quota limit reached'));
}
