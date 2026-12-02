import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

import type { AuditEvidenceRefV1 } from '@piggercode/protocol';

export type AuditEvidenceValidationError = Readonly<{
  ref: AuditEvidenceRefV1;
  reason: string;
}>;

export type AuditEvidenceValidationResult = Readonly<{
  valid: boolean;
  errors: readonly AuditEvidenceValidationError[];
}>;

function isDisallowedPathSyntax(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) return true;
  if (isAbsolute(trimmed)) return true;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return true;
  return false;
}

function isWithinRoot(rootPath: string, targetPath: string): boolean {
  const rel = relative(rootPath, targetPath);
  if (rel === '') return true;
  if (rel.startsWith('..')) return false;
  if (isAbsolute(rel)) return false;
  return true;
}

export function validateAuditEvidenceRefs(params: Readonly<{
  workspaceRoot: string;
  evidenceRefs: readonly AuditEvidenceRefV1[];
}>): AuditEvidenceValidationResult {
  const errors: AuditEvidenceValidationError[] = [];
  const rootResolved = existsSync(params.workspaceRoot)
    ? realpathSync(params.workspaceRoot)
    : resolve(params.workspaceRoot);

  for (const ref of params.evidenceRefs) {
    if (isDisallowedPathSyntax(ref.path)) {
      errors.push({
        ref,
        reason: 'Evidence path must be a relative path inside the workspace root',
      });
      continue;
    }

    const candidate = resolve(rootResolved, ref.path.trim());
    if (!isWithinRoot(rootResolved, candidate)) {
      errors.push({
        ref,
        reason: 'Evidence path escapes the workspace root',
      });
      continue;
    }

    if (!existsSync(candidate)) {
      errors.push({
        ref,
        reason: `Referenced file does not exist: ${ref.path}`,
      });
      continue;
    }

    let realCandidate: string;
    try {
      realCandidate = realpathSync(candidate);
      if (!isWithinRoot(rootResolved, realCandidate)) {
        errors.push({
          ref,
          reason: 'Evidence symlink target escapes the workspace root',
        });
        continue;
      }
      const st = statSync(realCandidate);
      if (!st.isFile()) {
        errors.push({
          ref,
          reason: `Referenced path is not a regular file: ${ref.path}`,
        });
        continue;
      }
    } catch {
      errors.push({
        ref,
        reason: `Unable to stat referenced file: ${ref.path}`,
      });
      continue;
    }

    if (ref.lineStart < 1 || ref.lineEnd < ref.lineStart) {
      errors.push({
        ref,
        reason: `Invalid line range ${ref.lineStart}..${ref.lineEnd}`,
      });
      continue;
    }

    let content: string;
    try {
      content = readFileSync(realCandidate, 'utf8');
    } catch {
      errors.push({
        ref,
        reason: `Unable to read referenced file: ${ref.path}`,
      });
      continue;
    }

    const totalLines = content.length === 0 ? 0 : content.split(/\r?\n/u).length;
    if (ref.lineEnd > totalLines) {
      errors.push({
        ref,
        reason: `Line range ${ref.lineStart}..${ref.lineEnd} exceeds file length (${totalLines} lines) in ${ref.path}`,
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
