import { type InventoryFile } from './collectFileInventory.ts';
import {
  containsRawNulByte,
  countActiveServerSnapshotEmptyMemoReads,
  countActiveServerSnapshotRefInitializerReads,
  countActiveServerSnapshotStateInitializerReads,
  countDirectDetachedSpawnCalls,
  isCanonicalTestSpawnHelperPath,
  isTestPolicyFile,
  stripStringsAndComments,
} from './testPolicySurface.ts';

interface PolicyRule {
  ruleId: string;
  message: string;
  isBrokenBy: (file: InventoryFile, codeText: string) => boolean;
}

export interface PolicyFinding {
  ruleId: string;
  filePath: string;
  message: string;
}

const APP_SOURCES = 'apps/ui/sources/';

const POLICY_RULES: readonly PolicyRule[] = [
  {
    ruleId: 'no-exclusive-tests',
    message: 'Focused tests are forbidden in committed test files.',
    isBrokenBy: ({ filePath }, codeText) => isTestPolicyFile(filePath)
      && /\b(?:it|test|describe)(?:\.(?:concurrent|sequential))?\.only\s*(?:\(|\.each\b)/.test(codeText),
  },
  {
    ruleId: 'no-hidden-skip-alias',
    message: 'Hidden skip aliases are forbidden in test files; use `it.skipIf(...)` or `describe.skipIf(...)` where the test is declared.',
    isBrokenBy: ({ filePath }, codeText) => isTestPolicyFile(filePath)
      && /\b(?:const|let|var)\s+\w+\s*=\s*[^?\n]*\?\s*(?:it|test|describe)\s*:\s*(?:it|test|describe)\.skip\b/.test(codeText),
  },
  {
    ruleId: 'no-raw-detached-background-test-spawn',
    message: 'Detached background test processes must use the canonical test spawn helpers instead of raw child_process.spawn.',
    isBrokenBy: ({ filePath, content }) => isTestPolicyFile(filePath)
      && !isCanonicalTestSpawnHelperPath(filePath)
      && countDirectDetachedSpawnCalls(filePath, content) > 0,
  },
  {
    ruleId: 'no-testkit-imports-in-runtime',
    message: 'Non-test source must not import @piggercode/tests internals.',
    isBrokenBy: ({ filePath, content }) => !isTestPolicyFile(filePath) && /@piggercode\/tests\//.test(content),
  },
  {
    ruleId: 'no-nul-byte-in-source',
    message:
      'Source contains a raw NUL byte. Git then classifies the file as binary and recursive rg/grep skip it silently, '
      + 'so negative-requirement audits over this file return false negatives. Write the separator as the \\u0000 escape instead.',
    isBrokenBy: ({ content }) => containsRawNulByte(content),
  },
  {
    ruleId: 'no-active-server-snapshot-empty-memo',
    message: 'Active server snapshots must not be captured in empty React useMemo dependencies; use useActiveServerSnapshot or include a reactive dependency.',
    isBrokenBy: ({ filePath, content }) => filePath.startsWith(APP_SOURCES)
      && countActiveServerSnapshotEmptyMemoReads(filePath, content) > 0,
  },
  {
    ruleId: 'no-active-server-snapshot-state-capture',
    message: 'Active server snapshots must not be captured in React state initializers; use useActiveServerSnapshot or useSyncExternalStore.',
    isBrokenBy: ({ filePath, content }) => filePath.startsWith(APP_SOURCES)
      && countActiveServerSnapshotStateInitializerReads(filePath, content) > 0,
  },
  {
    ruleId: 'no-active-server-snapshot-ref-capture',
    message: 'Active server snapshots must not be captured in React ref initializers; use useActiveServerSnapshot or capture inside the event that needs the current value.',
    isBrokenBy: ({ filePath, content }) => filePath.startsWith(APP_SOURCES)
      && countActiveServerSnapshotRefInitializerReads(filePath, content) > 0,
  },
];

export function collectPolicyFindings(files: readonly InventoryFile[]): readonly PolicyFinding[] {
  return files.flatMap((file) => {
    const codeText = stripStringsAndComments(file.content);
    return POLICY_RULES
      .filter((rule) => rule.isBrokenBy(file, codeText))
      .map(({ ruleId, message }) => ({ ruleId, message, filePath: file.filePath }));
  });
}
