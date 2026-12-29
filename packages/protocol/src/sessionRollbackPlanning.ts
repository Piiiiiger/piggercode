export type CompletedConversationTurn = Readonly<{
  userMessageSeq: number;
  startSeqInclusive: number;
  endSeqInclusive: number;
}>;

export type SessionRollbackPlan = Readonly<{
  numTurns: number;
  targetUserMessageSeq: number;
  range: Readonly<{
    startSeqInclusive: number;
    endSeqInclusive: number;
  }>;
}>;
