import { describe, expect, it } from 'vitest';

import {
  CODEX_ANSWERING_SCREEN,
  CODEX_COMMAND_CENTER_SCREEN,
  CODEX_KNOWN_COLOURS_START_SCREEN,
  CODEX_NARROW_OPEN_ELSEWHERE_SCREEN,
  CODEX_OPEN_ELSEWHERE_SCREEN,
  CODEX_START_SCREEN,
  CODEX_STARTING_TOOLS_FOR_A_TURN_SCREEN,
  CODEX_STARTING_TOOLS_SCREEN,
  CODEX_TRANSCRIPT_SCREEN,
  CODEX_TRUE_COLOUR_LIMIT_SCREEN,
  CODEX_TRUST_SCREEN,
  CODEX_ULTRA_START_SCREEN,
} from './__fixtures__/codexScreens';
import { isCodexTurnShown, readCodexConversationHolder, readCodexInputBox, readCodexStartupPrompt } from './codexScreen';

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

// Codex 0.180.0 without a login (captured 2026-12-24).
const SIGN_IN_CODEX_0180 = [
  `  ${ESC}[1mWelcome to Codex${ESC}[0m, OpenAI's command-line coding agent`,
  '',
  '  Choose how you want to use Codex.',
  '',
  `${ESC}[2m${ESC}[38;5;6m> 1. ${ESC}[0m${ESC}[38;5;6m${ESC}[49mSign in with ChatGPT`,
  `${ESC}[39m     ${ESC}[2mUsage included with Plus, Pro, Business, and Enterprise plans${ESC}[0m`,
  '',
  '  2. Sign in with Device Code',
  '  3. Sign in another way',
  '',
  `  ${ESC}[2mPress enter to continue${ESC}[0m`,
].join('\n');

describe('codexScreen', () => {
  it('tells a question Codex asks before its main screen, and which one means the login does not work', () => {
    expect(readCodexStartupPrompt(CODEX_TRUST_SCREEN)).toBe('question');
    // The same with its last answer marked.
    expect(readCodexStartupPrompt(CODEX_TRUST_SCREEN.replace(`${ESC}[1;7m› 1.`, '  1.').replace(`${ESC}[49m  2.`, `${ESC}[1;7m› 2.`))).toBe('question');
    expect(readCodexStartupPrompt(SIGN_IN_CODEX_0180)).toBe('sign_in');
    for (const screen of [CODEX_START_SCREEN, CODEX_STARTING_TOOLS_SCREEN, DRAFT_CODEX_0172, 'bash-5.2$ ']) {
      expect(readCodexStartupPrompt(screen)).toBeNull();
    }
  });

  it('tells a turn the user could interrupt from Codex starting its tools', () => {
    expect(isCodexTurnShown(CODEX_ANSWERING_SCREEN)).toBe(true);
    expect(isCodexTurnShown(CODEX_STARTING_TOOLS_FOR_A_TURN_SCREEN)).toBe(true);
    expect(isCodexTurnShown(`• Working (1m 3s • esc to interrupt)\n\n${EMPTY_CODEX_0172}`)).toBe(true);

    expect(isCodexTurnShown(CODEX_STARTING_TOOLS_SCREEN)).toBe(false);
    // A conversation about the very words Codex shows while it works.
    expect(isCodexTurnShown(`› what does "esc to interrupt" do?\n\n${CODEX_STARTING_TOOLS_SCREEN}`)).toBe(false);
  });

  it('tells a conversation another Codex has open, which has no input box, from one with those words in it', () => {
    for (const screen of [
      CODEX_OPEN_ELSEWHERE_SCREEN,
      CODEX_NARROW_OPEN_ELSEWHERE_SCREEN,
      // A message that was dictated has a red marker instead of a dim one.
      `${ESC}[1m${ESC}[38;5;1m› ${ESC}[0m${ESC}[38;5;255mReply with OK\n\n${ESC}[39m${CODEX_OPEN_ELSEWHERE_SCREEN.split('\n').slice(-4).join('\n')}`,
    ]) {
      expect(readCodexConversationHolder(screen)).toBe('elsewhere');
      expect(readCodexInputBox(screen)).toBe('unknown');
    }
    // Nothing says so any more, nor that it is open here.
    for (const screen of [CODEX_COMMAND_CENTER_SCREEN, CODEX_TRANSCRIPT_SCREEN, '']) {
      expect(readCodexConversationHolder(screen)).toBeNull();
      expect(readCodexInputBox(screen)).toBe('unknown');
    }
    // The last message holds a line like the one Codex draws under its input box.
    const withLine = CODEX_OPEN_ELSEWHERE_SCREEN.replace('Reply with OK', `Reply with OK\n  ${'─'.repeat(20)}`);
    expect(readCodexInputBox(withLine)).toBe('unknown');
    // The conversation with nothing under it: its last message is no draft, also where the style comes from the line above.
    const conversation = CODEX_OPEN_ELSEWHERE_SCREEN.split('\n').slice(0, -5).join('\n');
    expect(readCodexInputBox(conversation)).toBe('unknown');
    expect(readCodexConversationHolder(conversation)).toBeNull();
    expect(readCodexInputBox(`${ESC}[2m  Worked for 1s • 09:27\n› ${ESC}[0mReply with OK`)).toBe('unknown');
    // The chosen row of the list of conversations (`/resume`).
    expect(readCodexInputBox(`  ${ESC}[1;7m› ${ESC}[0;7m${ESC}[39m${ESC}[49m10s ago     ${ESC}[1mmy conversation`)).toBe('unknown');

    const notice = '  🔒  This conversation is open in another app\n      Close it there and press R to continue here.';
    const quoted = `${ESC}[1;2m› ${ESC}[0mWhat does it say?\n\n• Codex says:\n\n${notice}\n\n`;
    const typed = (draft: string) => quoted + CODEX_START_SCREEN.replace(/\u001b\[2mAsk Codex to do anything/, draft);
    for (const [screen, inputBox] of [
      [quoted + CODEX_START_SCREEN, 'empty'],
      // What a command printed is dim too.
      [`• Ran cat screen.txt\n${notice.replaceAll(/^ +/gm, `$&${ESC}[2m`)}${ESC}[0m\n\n${CODEX_START_SCREEN}`, 'empty'],
      [typed(`why this?\n${notice}`), 'draft'],
      // With the menu of commands open, or asking whether it may do something, nothing says whether the box is empty.
      [`${typed('/mod')}\n  /model      choose what model and reasoning effort to use`, 'unknown'],
      [`${quoted}  Allow Codex to run it?\n${ESC}[1m› 1. Yes${ESC}[0m\n  2. No`, 'unknown'],
    ] as const) {
      expect(readCodexConversationHolder(screen)).toBe('here');
      expect(readCodexInputBox(screen)).toBe(inputBox);
    }
  });

  it('distinguishes empty dim placeholder from typed drafts and fail-closes on approval choosers', () => {
    expect(readCodexInputBox(CODEX_ANSWERING_SCREEN)).toBe('empty');
    expect(readCodexInputBox('bash-5.2$ ')).toBe('unknown');
    // Codex is still drawing it.
    expect(readCodexInputBox(CODEX_START_SCREEN.split(`${ESC}[2mAsk Codex`)[0]!)).toBe('unknown');
    for (const screen of [
      CODEX_START_SCREEN, CODEX_ULTRA_START_SCREEN, CODEX_TRUE_COLOUR_LIMIT_SCREEN, CODEX_KNOWN_COLOURS_START_SCREEN,
    ]) {
      const typed = (draft: string) => screen.replace(/\u001b\[2mAsk Codex to do anything[^\n]*/, draft);
      expect(readCodexInputBox(screen)).toBe('empty');
      // What codex 0.180.0 shows under the box while its status line starts is no part of a draft.
      expect(readCodexInputBox(screen.replace(/[^\n]*for shortcuts$/, `${ESC}[39m  Initializing status line…\n  ${ESC}[1m?${ESC}[0m for shortcuts`))).toBe('empty');
      expect(readCodexInputBox(typed('look at the tests first'))).toBe('draft');
      // The further lines of a draft stand under its text, not under the marker.
      for (const lastLine of ['»', '›', '» wie geht es']) expect(readCodexInputBox(typed(`my question\n  ${lastLine}`))).toBe('draft');
      expect(readCodexInputBox(typed(`my question\n${'  and more\n'.repeat(20)}`))).toBe('draft');
      // Codex says nothing there itself, so the user does, if anything stands in the box at all.
      expect(readCodexInputBox(typed(`\n  after an empty line`))).toBe('draft');
      expect(readCodexInputBox(typed(''))).toBe('unknown');
      // The chosen row of a list: only a line that holds nothing but dim words is an empty box.
      expect(readCodexInputBox(typed(`${ESC}[2m2h ago ${ESC}[0;1mmy conversation${ESC}[0m`))).toBe('draft');
    }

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
});
