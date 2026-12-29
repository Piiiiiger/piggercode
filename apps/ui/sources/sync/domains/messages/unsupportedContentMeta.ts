import type { MessageMeta } from './messageMetaTypes';

export type UnsupportedContentKind =
    | 'unparsed-user-message'
    | 'unparsed-agent-message'
    | 'unsupported-agent-output'
    | 'unsupported-transcript-record';

const UNSUPPORTED_CONTENT_META_KEY = 'happierUnsupportedContentV1';

export function markUnsupportedContentMeta(meta: MessageMeta | undefined, kind: UnsupportedContentKind): MessageMeta {
    return {
        ...(meta ?? {}),
        [UNSUPPORTED_CONTENT_META_KEY]: kind,
    } as MessageMeta;
}
