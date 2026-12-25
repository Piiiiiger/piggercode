/**
 * A start can still ask for a session that goes on from the messages of another one (`sourceContext`). Refused by
 * everything that takes such a request, so nobody gets a session without them and is told that it worked.
 */
export const SOURCE_CONTEXT_UNSUPPORTED_MESSAGE =
  'A session cannot start from the messages of another session: it is the terminal of its agent, which does not take them over.';
