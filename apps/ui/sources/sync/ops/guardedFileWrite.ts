/**
 * Whether a machine refused a write because the file was not what the write expected (`expectedHash`): it was
 * changed, removed or created meanwhile, and nothing was written. The machine says so only in words.
 */
export function isGuardedWriteConflictError(error: string | undefined): boolean {
    if (!error) return false;
    return error.startsWith('File hash mismatch.')
        || error === 'File does not exist but hash was provided'
        || error === 'File already exists but was expected to be new';
}
