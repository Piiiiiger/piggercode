import { z } from 'zod';

/**
 * How much earlier conversation a request may ask to be carried over.
 *
 * The caller chooses `maxSeedChars`, and released clients clamp it to their own floor of 500 before
 * sending. The accepted range starts below that floor, so their requests keep parsing.
 */
export const PIGGERCODE_REPLAY_SEED_ACCEPTED_MIN_CHARS = 200;
export const PIGGERCODE_REPLAY_SEED_MAX_CHARS = 200_000;

/** Bounds on the legacy `recentMessagesCount` window. */
export const PIGGERCODE_REPLAY_RECENT_MESSAGES_MIN_COUNT = 1;
export const PIGGERCODE_REPLAY_RECENT_MESSAGES_MAX_COUNT = 500;

export const HappierReplayWireMaxSeedCharsSchema = z
  .number()
  .int()
  .min(PIGGERCODE_REPLAY_SEED_ACCEPTED_MIN_CHARS)
  .max(PIGGERCODE_REPLAY_SEED_MAX_CHARS);

export const HappierReplayRecentMessagesCountSchema = z
  .number()
  .int()
  .min(PIGGERCODE_REPLAY_RECENT_MESSAGES_MIN_COUNT)
  .max(PIGGERCODE_REPLAY_RECENT_MESSAGES_MAX_COUNT);
