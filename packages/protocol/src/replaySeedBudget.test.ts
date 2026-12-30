import { describe, expect, it } from 'vitest';

import { SessionForkRpcParamsSchema } from './sessionFork.js';
import { SessionContinueWithReplayRequestSchema } from './sessionContinueWithReplay.js';
import {
  PIGGERCODE_REPLAY_RECENT_MESSAGES_MAX_COUNT,
  PIGGERCODE_REPLAY_SEED_ACCEPTED_MIN_CHARS,
  PIGGERCODE_REPLAY_SEED_MAX_CHARS,
  HappierReplayRecentMessagesCountSchema,
  HappierReplayWireMaxSeedCharsSchema,
} from './replaySeedBudget.js';

describe('Replay seed budget bounds', () => {
  // A released client clamps against its own floor of 500 before sending,
  // so a reader that rejected those requests would break a shipped contract.
  it('accepts the budgets released clients send', () => {
    expect(HappierReplayWireMaxSeedCharsSchema.safeParse(500).success).toBe(true);
    expect(HappierReplayWireMaxSeedCharsSchema.safeParse(PIGGERCODE_REPLAY_SEED_ACCEPTED_MIN_CHARS).success).toBe(true);
    expect(HappierReplayWireMaxSeedCharsSchema.safeParse(PIGGERCODE_REPLAY_SEED_ACCEPTED_MIN_CHARS - 1).success).toBe(false);
    expect(HappierReplayWireMaxSeedCharsSchema.safeParse(PIGGERCODE_REPLAY_SEED_MAX_CHARS).success).toBe(true);
    expect(HappierReplayWireMaxSeedCharsSchema.safeParse(PIGGERCODE_REPLAY_SEED_MAX_CHARS + 1).success).toBe(false);
  });

  it('bounds the recent-messages window at the one window every owner uses', () => {
    expect(PIGGERCODE_REPLAY_RECENT_MESSAGES_MAX_COUNT).toBe(500);
    expect(HappierReplayRecentMessagesCountSchema.safeParse(500).success).toBe(true);
    expect(HappierReplayRecentMessagesCountSchema.safeParse(501).success).toBe(false);
    expect(HappierReplayRecentMessagesCountSchema.safeParse(0).success).toBe(false);
  });
});

describe('Replay wire ingresses read the released range', () => {
  it('keeps the fork and continue ingresses accepting a released-client budget', () => {
    const fork = SessionForkRpcParamsSchema.safeParse({
      v: 1,
      parentSessionId: 'parent',
      forkPoint: { type: 'latest' },
      replayMaxSeedChars: 500,
    });
    expect(fork.success).toBe(true);

    const continued = SessionContinueWithReplayRequestSchema.safeParse({
      previousSessionId: 'previous',
      maxSeedChars: 500,
    });
    expect(continued.success).toBe(true);
  });

  it('rejects a budget beyond the shared ceiling at the wire', () => {
    expect(SessionContinueWithReplayRequestSchema.safeParse({
      previousSessionId: 'previous',
      maxSeedChars: PIGGERCODE_REPLAY_SEED_MAX_CHARS + 1,
    }).success).toBe(false);
  });
});
