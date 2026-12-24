const ESC = '\u001b';

// Screens of codex 0.180.0 (`capture-pane -e`, 80 columns), started with an account's login on 2026-12-24.

/** While Codex reads its login (and the conversation it reopens), before it asks anything: its input box is there already. */
export const CODEX_START_SCREEN = [
  `  ${ESC}[38;5;75m>_ ${ESC}[1m${ESC}[39mOpenAI Codex${ESC}[0;2m${ESC}[39m${ESC}[49m (v0.180.0)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m     ${ESC}[2m/work/repo`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `${ESC}[38;5;244m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[1m${ESC}[39m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything`,
  `${ESC}[0m${ESC}[38;5;244m${ESC}[49m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[39m  ${ESC}[1m?${ESC}[0m${ESC}[39m${ESC}[49m for shortcuts`,
].join('\n');

/** The same with the reasoning effort ultra, which has another sign before the input box. */
export const CODEX_ULTRA_START_SCREEN = CODEX_START_SCREEN.replace(`${ESC}[39m›`, `${ESC}[38;5;141m»`);

/**
 * The same in a terminal whose colours Codex knows: the input box has a background instead of its two lines, and what is
 * typed into it is light grey here.
 */
export const CODEX_KNOWN_COLOURS_START_SCREEN = [
  `  ${ESC}[38;5;75m>_ ${ESC}[1m${ESC}[39mOpenAI Codex${ESC}[0;2m${ESC}[39m${ESC}[49m (v0.180.0)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m     ${ESC}[2m/work/repo`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `${ESC}[38;5;253m${ESC}[48;5;237m`,
  `${ESC}[1m›${ESC}[0m${ESC}[38;5;253m${ESC}[48;5;237m ${ESC}[2mAsk Codex to do anything${ESC}[0m${ESC}[38;5;253m${ESC}[48;5;237m`,
  '',
  `${ESC}[39m${ESC}[49m  Initializing status line…`,
  `  ${ESC}[1m${ESC}[38;5;253m←${ESC}[0m${ESC}[38;5;246m${ESC}[49m for agents · ${ESC}[1m${ESC}[38;5;253m?${ESC}[0m${ESC}[38;5;246m${ESC}[49m for shortcuts`,
].join('\n');

/** In a Git repository it was not told to trust. */
export const CODEX_TRUST_SCREEN = [
  `${ESC}[1m  Folder access`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[2m/work/repo`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  '  Trust this folder? Codex can read, edit, and run files here, subject to your',
  '  permission settings. Folder settings can run code automatically, even',
  '  without a model request. Continue only if you trust these files. Your trust',
  '  decision will be saved.',
  '',
  `${ESC}[1;7m› 1. Trust and continue`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  2. Back to Agent Command Center`,
  '',
  `  ${ESC}[1menter${ESC}[0;2m${ESC}[39m${ESC}[49m continue · ${ESC}[0;1m${ESC}[39m${ESC}[49mesc${ESC}[0;2m${ESC}[39m${ESC}[49m back · ${ESC}[0;1m${ESC}[39m${ESC}[49m^c${ESC}[0;2m${ESC}[39m${ESC}[49m quit`,
].join('\n');

/** Its main screen while its tools start, with nothing asked of it: the window title spins as in a turn. */
export const CODEX_STARTING_TOOLS_SCREEN = [
  `  ${ESC}[38;5;75m>_ ${ESC}[1m${ESC}[39mOpenAI Codex${ESC}[0;2m${ESC}[39m${ESC}[49m (v0.180.0)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m     ${ESC}[2m/work/repo`,
  '',
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[1m${ESC}[38;5;211mTip:${ESC}[0m${ESC}[39m${ESC}[49m Maximize usage with GPT-6.1 Sol. Try it on complex work for near-Astra`,
  '  performance at a lower cost.',
  '',
  `${ESC}[38;5;244m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[1m${ESC}[39m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything`,
  `${ESC}[0m${ESC}[38;5;244m${ESC}[49m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[39m  ${ESC}[38;5;102mCtx${ESC}[39m ${ESC}[38;5;237m──────${ESC}[39m ${ESC}[1m${ESC}[38;5;67m0%${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;242m·${ESC}[39m ${ESC}[38;5;102m5h${ESC}[39m ${ESC}[1m${ESC}[38;5;179m$0.00${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;242m·${ESC}[39m ${ESC}[38;5;102m7d${ESC}[39m ${ESC}[1m${ESC}[38;5;179m$0.00${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;242m·${ESC}[39m ${ESC}[38;5;102mS${ESC}[39m ${ESC}[1m${ESC}[38;5;179m$0.00${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;102mM${ESC}[39m ${ESC}[1m${ESC}[38;5;179m$0.00${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;102mall${ESC}[39m ${ESC}[1m${ESC}[38;5;179m$0.00${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;242m·${ESC}[39m ${ESC}[1m${ESC}[38;5;116mgpt-${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;242m·${ESC}[39m ${ESC}[38;5;173mrepo…`,
  `${ESC}[39m  ${ESC}[1m←${ESC}[0m${ESC}[39m${ESC}[49m for agents · ${ESC}[1m?${ESC}[0m${ESC}[39m${ESC}[49m for shortcuts                      ⚠ ${ESC}[38;5;179m3 warnings${ESC}[39m · ${ESC}[1mf2${ESC}[0m${ESC}[39m${ESC}[49m to view`,
].join('\n');

/** The same with a first message waiting for the tools. */
export const CODEX_STARTING_TOOLS_FOR_A_TURN_SCREEN = [
  `  ${ESC}[38;5;75m>_ ${ESC}[1m${ESC}[39mOpenAI Codex${ESC}[0;2m${ESC}[39m${ESC}[49m (v0.180.0)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m     ${ESC}[2m/work/repo`,
  '',
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[1m${ESC}[38;5;211mTip:${ESC}[0m${ESC}[39m${ESC}[49m Maximize usage with GPT-6.1 Sol. Try it on complex work for near-Astra`,
  '  performance at a lower cost.',
  '',
  '',
  `${ESC}[1;2m${ESC}[38;5;255m${ESC}[48;5;238m› ${ESC}[0m${ESC}[38;5;255m${ESC}[48;5;238mFix the login page`,
  '',
  `${ESC}[39m${ESC}[49m`,
  `• ${ESC}[2mStarting MCP servers (1/4): codex_apps, codex_tui, piggercode${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2m(0s • ${ESC}[0;1m${ESC}[39m${ESC}[49mesc${ESC}[0;2m${ESC}[39m${ESC}[49m to in…`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `${ESC}[38;5;244m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[1m${ESC}[39m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything`,
  `${ESC}[0m${ESC}[38;5;244m${ESC}[49m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[39m  Initializing status line…`,
  `  ${ESC}[1m←${ESC}[0m${ESC}[39m${ESC}[49m for agents · ${ESC}[1m?${ESC}[0m${ESC}[39m${ESC}[49m for shortcuts                      ⚠ ${ESC}[38;5;179m3 warnings${ESC}[39m · ${ESC}[1mf2${ESC}[0m${ESC}[39m${ESC}[49m to view`,
].join('\n');

/** Its main screen while it writes an answer: the status line is gone, its words are under the input box. */
export const CODEX_ANSWERING_SCREEN = [
  `${ESC}[1;2m${ESC}[38;5;255m${ESC}[48;5;238m› ${ESC}[0m${ESC}[38;5;255m${ESC}[48;5;238mFix the login page`,
  '',
  `${ESC}[2m${ESC}[39m${ESC}[49m• ${ESC}[0m${ESC}[39m${ESC}[49mline 0 of the answer, some words to fill it.`,
  '',
  `${ESC}[38;5;244m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[1m${ESC}[39m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything`,
  `${ESC}[0m${ESC}[38;5;244m${ESC}[49m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[39m  ${ESC}[38;5;102mCtx${ESC}[39m ${ESC}[38;5;237m──────${ESC}[39m ${ESC}[1m${ESC}[38;5;67m0%${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[38;5;242m15/258k${ESC}[39m`,
  `  ${ESC}[1m←${ESC}[0m${ESC}[39m${ESC}[49m for agents · ${ESC}[1mesc${ESC}[0m${ESC}[39m${ESC}[49m to interrupt                     ⚠ ${ESC}[38;5;179m4 warnings${ESC}[39m · ${ESC}[1mf2${ESC}[0m${ESC}[39m${ESC}[49m to view`,
].join('\n');

/** What a turn ends with when the account has nothing left. */
export const CODEX_LIMIT_SCREEN = [
  `${ESC}[1m${ESC}[38;5;255m${ESC}[48;5;238m› ${ESC}[0m${ESC}[38;5;255m${ESC}[48;5;238mFix the login page`,
  '',
  '',
  `${ESC}[38;5;1m${ESC}[49m■ You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to`,
  'purchase more credits or try again at 6:10 AM.',
  `${ESC}[39m`,
  `${ESC}[38;5;244m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[1m${ESC}[39m›${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2mAsk Codex to do anything`,
  `${ESC}[0m${ESC}[38;5;244m${ESC}[49m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[39m  ${ESC}[1m←${ESC}[0m${ESC}[39m${ESC}[49m for agents · ${ESC}[1m?${ESC}[0m${ESC}[39m${ESC}[49m for shortcuts`,
].join('\n');

/** The same in a terminal with 24-bit colours, which tmux 3.6 tells every program it is. */
export const CODEX_TRUE_COLOUR_LIMIT_SCREEN = CODEX_LIMIT_SCREEN
  .replaceAll('38;5;255', '38;2;238;238;238').replaceAll('48;5;238', '48;2;68;68;68').replaceAll('38;5;244', '38;2;128;128;128');

/** A conversation that another Codex has open: it is shown, and nothing can be typed into it. */
export const CODEX_OPEN_ELSEWHERE_SCREEN = [
  '',
  `  ${ESC}[38;5;75m>_ ${ESC}[1m${ESC}[39mOpenAI Codex${ESC}[0;2m${ESC}[39m${ESC}[49m (v0.180.0)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m     ${ESC}[2m/work/repo`,
  '',
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[1m${ESC}[38;5;211mTip:${ESC}[0m${ESC}[39m${ESC}[49m You can submit a turn while Codex is working to steer its behavior.`,
  '',
  '',
  `${ESC}[1;2m${ESC}[38;5;255m${ESC}[48;5;238m› ${ESC}[0m${ESC}[38;5;255m${ESC}[48;5;238mReply with OK`,
  '',
  '',
  `${ESC}[2m${ESC}[39m${ESC}[49m• ${ESC}[0m${ESC}[39m${ESC}[49mOK`,
  '',
  `${ESC}[2m  Worked for 1s • 09:27`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  '',
  `  🔒  ${ESC}[1mThis conversation is open in another app${ESC}[0m${ESC}[39m${ESC}[49m                      ${ESC}[1m${ESC}[38;5;75mr${ESC}[0m${ESC}[39m${ESC}[49m to retry`,
  `      ${ESC}[2mClose it there and press R to continue here.`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `   ${ESC}[1mr${ESC}[0m${ESC}[39m${ESC}[49m retry   ${ESC}[1mf${ESC}[0m${ESC}[39m${ESC}[49m fork   ${ESC}[1m←/esc${ESC}[0m${ESC}[39m${ESC}[49m command center   ${ESC}[1m^c/q${ESC}[0m${ESC}[39m${ESC}[49m exit   ${ESC}[1m^t${ESC}[0m${ESC}[39m${ESC}[49m transcript`,
].join('\n');

/** The end of the same on a phone, 34 columns wide. */
export const CODEX_NARROW_OPEN_ELSEWHERE_SCREEN = [
  `  🔒  ${ESC}[1mThis conversation is open`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[1min another app`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[1m${ESC}[38;5;75mr${ESC}[0m${ESC}[39m${ESC}[49m to retry`,
  `      ${ESC}[2mClose it there and press R`,
  `${ESC}[0m${ESC}[39m${ESC}[49m      ${ESC}[2mto continue here.`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `   ${ESC}[1mr${ESC}[0m${ESC}[39m${ESC}[49m retry   ${ESC}[1mf${ESC}[0m${ESC}[39m${ESC}[49m fork   ${ESC}[1m←/esc`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  command center   ${ESC}[1m^c/q${ESC}[0m${ESC}[39m${ESC}[49m exit   ${ESC}[1m^t`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  transcript`,
].join('\n');

/** What `esc` shows in a conversation that is open elsewhere, and in any other: its title stays the same. */
export const CODEX_COMMAND_CENTER_SCREEN = [
  `  ${ESC}[1mAgent command center${ESC}[0;2m${ESC}[39m${ESC}[49m  Group: Project  ^g`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `  ${ESC}[1;4m All 2 ${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2m Needs you 0 ${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2m Working 0 ${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2m Ready 1 ${ESC}[0m${ESC}[39m${ESC}[49m ${ESC}[2m Inactive 1`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[2m${'─'.repeat(76)}`,
  `${ESC}[0m${ESC}[39m${ESC}[49m      ${ESC}[2mTasks${ESC}[0m${ESC}[39m${ESC}[49m                                                 ${ESC}[2mStatus${ESC}[0m${ESC}[39m${ESC}[49m    ${ESC}[2mUpdated`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `  ${ESC}[2m/work/repo  2`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[1;7m› ${ESC}[48;5;244m○${ESC}[49m Fix login                                             Ready      9s ago`,
  `${ESC}[0m${ESC}[39m${ESC}[49m    ${ESC}[38;5;244m○${ESC}[39m ${ESC}[38;2;180;190;254mRelease notes                                        ${ESC}[39m  Inactive  ${ESC}[2m30s ago`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `  ${ESC}[1m?${ESC}[0m${ESC}[39m${ESC}[49m help · ${ESC}[1mesc${ESC}[0m${ESC}[39m${ESC}[49m back · ${ESC}[1m↑/↓${ESC}[0m${ESC}[39m${ESC}[49m move · ${ESC}[1menter${ESC}[0m${ESC}[39m${ESC}[49m open · ${ESC}[1mn${ESC}[0m${ESC}[39m${ESC}[49m new`,
].join('\n');

/** What `^t` shows in the same two cases. */
export const CODEX_TRANSCRIPT_SCREEN = [
  `${ESC}[2m/ T R A N S C R I P T ${'/ '.repeat(29)}`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `  ${ESC}[38;5;75m>_ ${ESC}[1m${ESC}[39mOpenAI Codex${ESC}[0;2m${ESC}[39m${ESC}[49m (v0.180.0)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m     ${ESC}[2m/work/repo`,
  `${ESC}[0m${ESC}[39m${ESC}[49m`,
  `${ESC}[38;5;255m${ESC}[48;5;238m`,
  `${ESC}[1;2m› ${ESC}[0m${ESC}[38;5;255m${ESC}[48;5;238mReply with OK`,
  '',
  `${ESC}[2m${ESC}[39m${ESC}[49m• ${ESC}[0m${ESC}[39m${ESC}[49mOK`,
  '',
  `${ESC}[2m  Worked for 1s • 09:27`,
  `${ESC}[0;1m${ESC}[39m${ESC}[49m^space${ESC}[0;2m${ESC}[39m${ESC}[49m select`,
  ` ${ESC}[0;1m${ESC}[39m${ESC}[49m↑/↓${ESC}[0;2m${ESC}[39m${ESC}[49m to scroll · ${ESC}[0;1m${ESC}[39m${ESC}[49mpgup/pgdn${ESC}[0;2m${ESC}[39m${ESC}[49m to page · ${ESC}[0;1m${ESC}[39m${ESC}[49mhome/end${ESC}[0;2m${ESC}[39m${ESC}[49m to jump`,
  ` ${ESC}[0;1m${ESC}[39m${ESC}[49mq${ESC}[0;2m${ESC}[39m${ESC}[49m close · ${ESC}[0;1m${ESC}[39m${ESC}[49mf3${ESC}[0;2m${ESC}[39m${ESC}[49m find · ${ESC}[0;1m${ESC}[39m${ESC}[49mesc${ESC}[0;2m${ESC}[39m${ESC}[49m browse prompts`,
].join('\n');
