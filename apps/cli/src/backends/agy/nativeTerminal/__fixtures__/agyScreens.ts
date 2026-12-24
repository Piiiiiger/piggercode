const ESC = '\u001b';

/*
 * agy 1.6.3's screen as `tmux capture-pane -e` gives it. The quota screens were made with every model answer refused by
 * a local stand-in for agy's service.
 */

/** agy 1.6.3 asking whether to trust a folder, as `tmux capture-pane -e` gives it. */
export const AGY_TRUST_SCREEN = [
  `${ESC}[1m${ESC}[33mAccessing workspace:`,
  ``,
  `${ESC}[39m/repo`,
  ``,
  `${ESC}[0m${ESC}[39m${ESC}[49mDo you trust the contents of this project?`,
  ``,
  `${ESC}[38;5;69mAntigravity CLI${ESC}[39m requires permission to read, edit, and execute files here.`,
  ``,
  `${ESC}[94m> Yes, I trust this folder`,
  `${ESC}[39m  ${ESC}[90mNo, exit${ESC}[39m`,
  ``,
  `  ${ESC}[1m${ESC}[94m↑/↓${ESC}[0m${ESC}[90m${ESC}[49m Navigate · ${ESC}[1m${ESC}[94menter${ESC}[0m${ESC}[90m${ESC}[49m Confirm`,
  `${ESC}[39m                                                                                             ${ESC}[33mauto${ESC}[2m${ESC}[39m · Gemini Helium · high`,
].join('\n');

/** A turn refused because the quota is used up, with the menu agy opens under it. */
export const AGY_QUOTA_SCREEN = [
  ``,
  `${ESC}[90m────────────────────────────────────────────────────────────`,
  `${ESC}[1m${ESC}[34m> Say hi`,
  ``,
  `${ESC}[0m${ESC}[31m${ESC}[49m⚠ You've reached your Google AI Pro quota limit. Resets 5:34 AM.`,
  `${ESC}[90mError ID: c11a9fa5-2fb0-42bc-9272-f86d2d09bb31-1`,
  ``,
  ``,
  `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)`,
  `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[38;5;69mAntigravity CLI${ESC}[39m  ${ESC}[1m${ESC}[37mquota limit reached`,
  `${ESC}[39mQuota limit reached${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[2m(Google AI Pro)`,
  ``,
  `${ESC}[0m${ESC}[94m${ESC}[49m> Switch model`,
  `${ESC}[39m  ${ESC}[2mContinue with another available model (/model)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  Not now`,
  `  ${ESC}[2mWait until quota resets 5:34 AM`,
  ``,
  `${ESC}[0;1m${ESC}[39m${ESC}[49mKeyboard: ${ESC}[0m${ESC}[94m${ESC}[49m↑/↓${ESC}[39m ${ESC}[90mNavigate${ESC}[39m  ${ESC}[94menter${ESC}[39m ${ESC}[90mSelect${ESC}[39m  ${ESC}[94mesc${ESC}[39m ${ESC}[90mClose${ESC}[39m`,
  ``,
  `                                                                                             ${ESC}[33mauto${ESC}[2m${ESC}[39m · Gemini Helium · high`,
].join('\n');

/** The same refusal once the conversation was opened again. */
export const AGY_QUOTA_SCREEN_REOPENED = [
  ``,
  `${ESC}[90m────────────────────────────────────────────────────────────`,
  ``,
  `${ESC}[0m${ESC}[31m${ESC}[49m⚠ Individual quota reached. Contact your administrator to enable overages. Resets in 3h12m0s.`,
  `${ESC}[90mError ID: c11a9fa5-2fb0-42bc-9272-f86d2d09bb31-1`,
  ``,
  ``,
  `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)`,
  `${ESC}[90m────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────`,
].join('\n');

/** A refusal on a phone's 46 columns, its menu closed. */
export const AGY_QUOTA_SCREEN_NARROW = [
  ``,
  `───────────────────────────────────────────${ESC}[39m`,
  `${ESC}[1m${ESC}[34m> Say hi`,
  ``,
  `${ESC}[0m${ESC}[31m${ESC}[49m⚠ You've reached your Antigravity Starter${ESC}[39m`,
  `${ESC}[31mQuota quota limit. Resets 5:33 AM.`,
  `${ESC}[90mUpgrade your plan:${ESC}[39m`,
  `${ESC}[4m${ESC}[34mhttps://antigravity.google/g1-upgrade?${ESC}[0m${ESC}[39m${ESC}[49m`,
  `${ESC}[4m${ESC}[34mutm_campaign=argon_cli_limit`,
  `${ESC}[0m${ESC}[90m${ESC}[49mError ID: 10c41ff9-31fc-48fa-a40e-`,
  `fbc9be3e59f5-1`,
  ``,
  ``,
  `──────────────────────────────────────────────`,
  `${ESC}[94m>${ESC}[39m ${ESC}[90mAuto mode: edits & safe commands auto-ap...${ESC}[39m`,
  `${ESC}[90m──────────────────────────────────────────────`,
  `? for shortcuts${ESC}[39m    ${ESC}[33mauto${ESC}[2m${ESC}[39m · Gemini Helium · high`,
].join('\n');

/** A refusal on 80 x 24, the size of a terminal nobody opened: the menu leaves only the end of the notice. */
export const AGY_QUOTA_SCREEN_LOW = [
  `${ESC}[90mError ID: 37dbc5cb-22e0-4089-8d91-5a65dc44a6d5-1`,
  ``,
  `────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[94m>${ESC}[39m`,
  `${ESC}[90m────────────────────────────────────────────────────────────────────────────────`,
  `${ESC}[38;5;69mAntigravity CLI${ESC}[39m  ${ESC}[1m${ESC}[37mquota limit reached`,
  `${ESC}[39mQuota limit reached${ESC}[0m${ESC}[39m${ESC}[49m  ${ESC}[2m(Google AI Pro)`,
  ``,
  `${ESC}[0m${ESC}[94m${ESC}[49m> Upgrade to AI Ultra${ESC}[39m`,
  `  ${ESC}[2mHigher rate limits and faster quota refreshes`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  Add AI credits`,
  `  ${ESC}[2mPurchase top-up credits in your browser`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  Switch model`,
  `  ${ESC}[2mContinue with another available model (/model)`,
  `${ESC}[0m${ESC}[39m${ESC}[49m  Not now`,
  `  ${ESC}[2mWait until quota resets 5:34 AM`,
  ``,
  `${ESC}[0;1m${ESC}[39m${ESC}[49mKeyboard: ${ESC}[0m${ESC}[94m${ESC}[49m↑/↓${ESC}[39m ${ESC}[90mNavigate${ESC}[39m  ${ESC}[94menter${ESC}[39m ${ESC}[90mSelect${ESC}[39m  ${ESC}[94mesc${ESC}[39m ${ESC}[90mClose${ESC}[39m`,
].join('\n');
