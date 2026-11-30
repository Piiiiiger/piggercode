import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { isInSharedFolder } from '@/integrations/folderShare/sharedFolderHealth';

export type GitSummary = Readonly<{
  branch: string;
  dirty: boolean;
  ahead: number;
  behind: number;
}>;

function resolveGitDirFromWorkingDirectory(startDir: string): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 32; depth += 1) {
    const dotGit = join(current, '.git');
    try {
      const st = statSync(dotGit);
      if (st.isDirectory()) return dotGit;
      if (st.isFile()) {
        const raw = readFileSync(dotGit, 'utf8').trim();
        if (raw.startsWith('gitdir:')) {
          const target = raw.slice('gitdir:'.length).trim();
          const resolved = resolve(current, target);
          if (existsSync(resolved)) return resolved;
        }
      }
    } catch {
      // Keep walking upward until filesystem root.
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function readBranchFromGitHeadFile(gitDir: string): string | null {
  try {
    const headRaw = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (!headRaw) return null;
    if (headRaw.startsWith('ref: ')) {
      const ref = headRaw.slice('ref: '.length).trim();
      const prefix = 'refs/heads/';
      return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
    }
    return headRaw.slice(0, 7);
  } catch {
    return null;
  }
}

function isLikelyNetworkMountFromProc(targetPath: string): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const mounts = readFileSync('/proc/mounts', 'utf8');
    const resolved = resolve(targetPath);
    let bestMountPoint = '';
    let bestFsType = '';
    for (const line of mounts.split('\n')) {
      if (!line) continue;
      const parts = line.split(' ');
      const mountPoint = (parts[1] ?? '').replace(/\\040/g, ' ');
      const fsType = parts[2] ?? '';
      if (
        (resolved === mountPoint || resolved.startsWith(mountPoint === '/' ? '/' : `${mountPoint}/`))
        && mountPoint.length >= bestMountPoint.length
      ) {
        bestMountPoint = mountPoint;
        bestFsType = fsType;
      }
    }
    return bestFsType.includes('sshfs') || bestFsType.includes('fuse.') || bestFsType === 'nfs' || bestFsType === 'nfs4' || bestFsType === 'cifs' || bestFsType === 'smb3';
  } catch {
    return false;
  }
}

export function isSharedOrNetworkMount(
  targetPath: string,
  inSharedFolder: (path: string) => boolean = isInSharedFolder,
): boolean {
  if (!targetPath || !targetPath.trim()) return false;
  return inSharedFolder(targetPath) || isLikelyNetworkMountFromProc(targetPath);
}

function parsePorcelainV2BranchOutput(output: string): GitSummary | null {
  let branch = '';
  let oid = '';
  let dirty = false;
  let ahead = 0;
  let behind = 0;

  for (const line of output.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      branch = line.slice('# branch.head '.length).trim();
    } else if (line.startsWith('# branch.oid ')) {
      oid = line.slice('# branch.oid '.length).trim();
    } else if (line.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(line);
      if (match) {
        ahead = Number.parseInt(match[1] ?? '0', 10);
        behind = Number.parseInt(match[2] ?? '0', 10);
      }
    } else if (line.trim() && !line.startsWith('#')) {
      dirty = true;
    }
  }

  if (branch === '(detached)') {
    branch = oid && oid !== '(initial)' ? oid.slice(0, 7) : 'detached';
  }
  return branch ? { branch, dirty, ahead, behind } : null;
}

export function readGitSummary(
  cwd: string | null | undefined,
  options?: Readonly<{
    skipSubprocess?: boolean;
    timeoutMs?: number;
    inSharedFolder?: (path: string) => boolean;
  }>,
): GitSummary | null {
  if (!cwd) return null;
  if (isSharedOrNetworkMount(cwd, options?.inSharedFolder)) {
    return null;
  }

  const gitDir = resolveGitDirFromWorkingDirectory(cwd);
  if (!gitDir) return null;

  const headBranch = readBranchFromGitHeadFile(gitDir);
  if (options?.skipSubprocess) {
    return headBranch ? { branch: headBranch, dirty: false, ahead: 0, behind: 0 } : null;
  }

  const result = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain=v2', '--branch'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
    timeout: options?.timeoutMs ?? 200,
  });

  if (!result.error && result.status === 0 && result.stdout) {
    const parsed = parsePorcelainV2BranchOutput(result.stdout);
    if (parsed) return parsed;
  }

  return headBranch ? { branch: headBranch, dirty: false, ahead: 0, behind: 0 } : null;
}
