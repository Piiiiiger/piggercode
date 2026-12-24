import { describe, expect, it } from 'vitest';

import {
  AGY_QUOTA_SCREEN,
  AGY_QUOTA_SCREEN_LOW,
  AGY_QUOTA_SCREEN_NARROW,
  AGY_QUOTA_SCREEN_REOPENED,
  AGY_TRUST_SCREEN,
} from './__fixtures__/agyScreens';
import { hasAgyLimitMenu, hasAgyStartupQuestion, isAgyLimitNotice, readAgyInputBox, readAgyLimitNotices } from './agyScreen';

const ESC = '\u001b';
const RULE = '─'.repeat(100);

/** agy 1.5.18's screen as `tmux capture-pane -e` gives it (the account's email and folder left out). */
function screen(boxLines: readonly string[], options: Readonly<{ bottomRule?: string; above?: readonly string[] }> = {}): string {
  return [
    ` ${ESC}[1m${ESC}[94mAntigravity CLI 1.5.18${ESC}[0m`,
    `     ${ESC}[90mGemini 4 Neon (High)${ESC}[39m`,
    ...(options.above ?? []),
    RULE,
    ...boxLines,
    options.bottomRule ?? `${ESC}[90m${RULE}`,
    `? for shortcuts${ESC}[39m                                  ${ESC}[33mauto${ESC}[2m${ESC}[39m · Gemini 4 Neon · high`,
  ].join('\n');
}

describe('readAgyInputBox', () => {
  it('takes the grey placeholder of an empty box for empty', () => {
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)`]))).toBe('empty');
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[90mPlan mode: research & plan only`], { bottomRule: RULE }))).toBe('empty');
  });

  it('takes other ways to draw a placeholder grey for empty too', () => {
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[2mAuto mode`]))).toBe('empty');
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[38;5;244mAuto mode`]))).toBe('empty');
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m `]))).toBe('empty');
  });

  it('takes text in the normal colour for a draft, including a draft that looks like the placeholder', () => {
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m hello draft`]))).toBe('draft');
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m Auto mode: edits & safe commands auto-approved`]))).toBe('draft');
    // Typed after the placeholder was shown: the placeholder goes, the text is plain.
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[0mx`]))).toBe('draft');
  });

  it('finds a draft on a later line of a box that holds several', () => {
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode`, `${ESC}[39m  second line typed`]))).toBe('draft');
  });

  it('is unknown, never empty, when no input box is on screen', () => {
    // A confirmation dialog: rules, but no prompt line.
    expect(readAgyInputBox(screen(['Run this command?', '  1. Yes', '  2. No']))).toBe('unknown');
    expect(readAgyInputBox('plain text only')).toBe('unknown');
    expect(readAgyInputBox('')).toBe('unknown');
    // Two rules with nothing between them.
    expect(readAgyInputBox(screen([]))).toBe('unknown');
  });

  it('reads the box nearest the bottom when older output above shows rules too', () => {
    const old = [RULE, `${ESC}[94m>${ESC}[39m an old line`, RULE];
    expect(readAgyInputBox(screen([`${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode`], { above: old }))).toBe('empty');
  });
});

describe('hasAgyStartupQuestion', () => {
  it('sees the question whether to trust the folder, and none on agy\'s main screen', () => {
    expect(hasAgyStartupQuestion(AGY_TRUST_SCREEN)).toBe(true);
    expect(hasAgyStartupQuestion(screen([`${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode: edits & safe commands auto-approved`]))).toBe(false);
    expect(hasAgyStartupQuestion(screen([`${ESC}[94m>${ESC}[39m what does "enter Confirm" do?`]))).toBe(false);
    expect(hasAgyStartupQuestion('')).toBe(false);
  });
});

describe('readAgyLimitNotices', () => {
  const ID = '10c41ff9-31fc-48fa-a40e-fbc9be3e59f5-1';
  const NEXT_ID = '10c41ff9-31fc-48fa-a40e-fbc9be3e59f5-3';
  const REFUSAL = 'fbc9be3e59f5-1';
  const NEXT_REFUSAL = 'fbc9be3e59f5-3';
  const NOTICE = '⚠ Individual quota reached. Resets in 3h 12m.';

  it('names a refusal by the end of the id agy gave it, however the notice is worded or wrapped', () => {
    const refusal = 'f86d2d09bb31-1';
    expect(readAgyLimitNotices(AGY_QUOTA_SCREEN)).toEqual([refusal]);
    expect(readAgyLimitNotices(AGY_QUOTA_SCREEN_REOPENED)).toEqual([refusal]);
    expect(readAgyLimitNotices(AGY_QUOTA_SCREEN_NARROW)).toEqual([REFUSAL]);
  });

  it('knows the refusal an open menu is about by what a low terminal keeps of its id', () => {
    expect(readAgyLimitNotices(AGY_QUOTA_SCREEN_LOW)).toEqual(['5a65dc44a6d5-1']);
    // 46 columns break the id, and the menu leaves its last line.
    expect(readAgyLimitNotices(AGY_QUOTA_SCREEN_LOW.replace(/^.*Error ID: .*$/m, '5a65dc44a6d5-1'))).toEqual(['5a65dc44a6d5-1']);
    // With no menu open it can be the id of any other error.
    expect(readAgyLimitNotices([`Error ID: ${ID}`, '', RULE, `${ESC}[94m>${ESC}[39m `, RULE].join('\n'))).toEqual([]);
  });

  it.each([
    'You\'ve reached your quota limit.',
    'You\'ve reached your Google AI Pro quota limit. Resets Dec 27, 5:33 AM.',
    'Third-party quota reached. Contact your administrator to enable overages. Resets in 3h12m0s.',
    '5-hour usage limit reached. Resets in 3h12m0s.',
    'You have exhausted your capacity on this model. Your quota will reset after 3h12m0s.',
  ])('takes "%s" for a used-up quota', (words) => {
    expect(isAgyLimitNotice(`⚠ ${words}`)).toBe(true);
    expect(readAgyLimitNotices([`⚠ ${words}`, `Error ID: ${ID}`].join('\n'))).toEqual([REFUSAL]);
  });

  it('takes only agy\'s own notice above the input box: not the same words in a draft, below it, or in other text', () => {
    const box = [RULE, `${ESC}[94m>${ESC}[39m ⚠ Individual quota reached. Resets in 1h`, `${ESC}[90m${RULE}`].join('\n');
    expect(readAgyLimitNotices(box)).toEqual([]);
    expect(readAgyLimitNotices([RULE, `${ESC}[94m>${ESC}[39m `, RULE, NOTICE, `Error ID: ${ID}`].join('\n'))).toEqual([]);
    expect(readAgyLimitNotices(['the docs say quota reached means wait', 'Individual quota reached? Resets in nowhere'].join('\n'))).toEqual([]);
    expect(readAgyLimitNotices(['⚠ Agent execution terminated due to error.', `Error ID: ${ID}`].join('\n'))).toEqual([]);
    // Neither an id nor a reset time: not agy's notice.
    expect(readAgyLimitNotices(['⚠ Individual quota reached', 'something else'].join('\n'))).toEqual([]);
    expect(readAgyLimitNotices(['⚠ Individual quota reached', '', `Error ID: ${ID}`].join('\n'))).toEqual([]);
    expect(readAgyLimitNotices([NOTICE, `Error ID: ${ID}`, RULE, `${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode`, `${ESC}[90m${RULE}`].join('\n'))).toHaveLength(1);
  });

  it('knows a notice without an id by its own words, not by what is printed below it later', () => {
    const first = readAgyLimitNotices(NOTICE);
    expect(first).toHaveLength(1);
    expect(readAgyLimitNotices([NOTICE, 'agy: thinking about something else'].join('\n'))).toEqual(first);
    expect(readAgyLimitNotices(['⚠ Individual quota reached.', 'Resets in 3h 12m.'].join('\n'))).toEqual(first);
    expect(readAgyLimitNotices('⚠ Individual quota reached. Resets in 1h 2m.')).not.toEqual(first);
  });

  it('tells a second refusal from the first', () => {
    expect(readAgyLimitNotices([NOTICE, `Error ID: ${ID}`, NOTICE, `Error ID: ${NEXT_ID}`].join('\n'))).toEqual([REFUSAL, NEXT_REFUSAL]);
  });
});

describe('hasAgyLimitMenu', () => {
  it('sees the menu agy opens under its notice, and none once it is closed', () => {
    expect(hasAgyLimitMenu(AGY_QUOTA_SCREEN)).toBe(true);
    expect(hasAgyLimitMenu(AGY_QUOTA_SCREEN_LOW)).toBe(true);
    expect(hasAgyLimitMenu(AGY_QUOTA_SCREEN_NARROW)).toBe(false);
    expect(hasAgyLimitMenu(screen([`${ESC}[94m>${ESC}[39m `], { above: ['Quota limit reached  (Google AI Pro)'] }))).toBe(false);
    expect(hasAgyLimitMenu('Quota limit reached')).toBe(false);
  });
});
