import { describe, expect, it } from 'vitest';

import { isCodexScreenStarted, readCodexInputBox, readCodexLimitNotices } from './codexScreen';

const ESC = '\u001b';

const EMPTY_CODEX_0172 = [
  `${ESC}[2m╭────────────────────────────────────────────╮${ESC}[0m`,
  `${ESC}[2m│${ESC}[0m >_ ${ESC}[1mOpenAI Codex${ESC}[0m (v0.172.0)                 ${ESC}[2m│${ESC}[0m`,
  `${ESC}[2m╰────────────────────────────────────────────╯${ESC}[0m`,
  '',
  `${ESC}[1m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything${ESC}[0m`,
  '',
  `  ${ESC}[2mgpt-5.4 high · 100% left · ~/code/repo${ESC}[0m`,
].join('\n');

const DRAFT_CODEX_0172 = [
  `${ESC}[2m╭────────────────────────────────────────────╮${ESC}[0m`,
  `${ESC}[2m│${ESC}[0m >_ ${ESC}[1mOpenAI Codex${ESC}[0m (v0.172.0)                 ${ESC}[2m│${ESC}[0m`,
  `${ESC}[2m╰────────────────────────────────────────────╯${ESC}[0m`,
  '',
  `${ESC}[1m›${ESC}[0m${ESC}[39m${ESC}[49m fix the failing migration`,
  '',
  `  ${ESC}[2mgpt-5.4 high · 98% left · ~/code/repo${ESC}[0m`,
].join('\n');

describe('codexScreen', () => {
  it('distinguishes empty dim placeholder from typed drafts and fail-closes on approval choosers', () => {
    expect(isCodexScreenStarted('bash-5.2$ ')).toBe(false);
    expect(readCodexInputBox('bash-5.2$ ')).toBe('unknown');

    expect(isCodexScreenStarted(EMPTY_CODEX_0172)).toBe(true);
    expect(readCodexInputBox(EMPTY_CODEX_0172)).toBe('empty');

    expect(readCodexInputBox(DRAFT_CODEX_0172)).toBe('draft');

    const chooser = [
      'Allow Codex to run `rm -rf build`?',
      `${ESC}[1m› 1. Yes${ESC}[0m`,
      '  2. No',
    ].join('\n');
    expect(readCodexInputBox(chooser)).toBe('unknown');

    const withColoredCustomStatusline = [
      `${ESC}[2m╭────────────────────────────────────────────╮${ESC}[0m`,
      `${ESC}[2m│${ESC}[0m >_ ${ESC}[1mOpenAI Codex${ESC}[0m (v0.172.0)                 ${ESC}[2m│${ESC}[0m`,
      `${ESC}[2m╰────────────────────────────────────────────╯${ESC}[0m`,
      '',
      `${ESC}[1m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything${ESC}[0m`,
      `  ${ESC}[38;2;128;136;152mCtx${ESC}[0m ${ESC}[38;2;86;156;214m━━━${ESC}[38;2;58;62;72m───${ESC}[0m ${ESC}[1;38;2;86;156;214m31%${ESC}[0m · ${ESC}[38;2;120;196;214mGPT 6.2 Sol${ESC}[0m`,
      `  ${ESC}[2m← for agents · ? for shortcuts${ESC}[0m`,
    ].join('\n');
    expect(readCodexInputBox(withColoredCustomStatusline)).toBe('empty');
  });

  it('extracts usage-limit notices above the composer without matching user drafts', () => {
    const withLimit = EMPTY_CODEX_0172.replace(
      `${ESC}[1m›${ESC}[0m`,
      `■ You've hit your usage limit. Upgrade to Pro or try again in 2h 15m.\n\n${ESC}[1m›${ESC}[0m`,
    );
    expect(readCodexLimitNotices(withLimit)).toEqual([
      "■ You've hit your usage limit. Upgrade to Pro or try again in 2h 15m.",
    ]);

    const draftMentioningLimit = DRAFT_CODEX_0172.replace(
      'fix the failing migration',
      "You've hit your usage limit",
    );
    expect(readCodexLimitNotices(draftMentioningLimit)).toEqual([]);
  });
});
