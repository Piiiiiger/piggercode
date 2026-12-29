import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';

import { resolveFirstPartyInstallLayout } from '@piggercode/cli-common/firstPartyRuntime';
import type { PublicReleaseRingId } from '@piggercode/release-runtime/releaseRings';

import { getAllProcessInfosWindows, isWindowsHappyHostProcessCandidate } from '@/daemon/doctor';
import { collectConfigReferencedManagedCliVersionIds } from '@/terminal/statusline/resolveStatuslineLaunch';

function normalizeSearchText(value: string, platform: NodeJS.Platform): string {
  const normalized = String(value ?? '').replace(/^\\\\\?\\/, '').replaceAll('\\', '/');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function collectVersionsDirPrefixes(versionsDir: string, platform: NodeJS.Platform): string[] {
  const prefixes = new Set<string>();
  const add = (dir: string) => {
    const norm = normalizeSearchText(dir, platform).replace(/\/+$/, '');
    if (norm) prefixes.add(`${norm}/`);
  };
  add(versionsDir);
  try {
    add(realpathSync(versionsDir));
  } catch {
    // versionsDir may not exist yet or realpath may be unavailable.
  }
  return [...prefixes];
}

function collectLinuxProcessObservations(): string[] {
  const myPid = process.pid;
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const entries = readdirSync('/proc', { withFileTypes: true });
  const observations: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const pid = Number.parseInt(entry.name, 10);
    if (pid === myPid) continue;
    const procDir = `/proc/${entry.name}`;
    if (uid !== null) {
      try {
        if (statSync(procDir).uid !== uid) continue;
      } catch {
        continue;
      }
    }
    try {
      const cmdline = readFileSync(`${procDir}/cmdline`, 'utf8');
      for (const token of cmdline.split('\0')) {
        if (token) observations.push(token);
      }
    } catch {
      // Process may have exited mid-scan.
    }
    try {
      observations.push(readlinkSync(`${procDir}/exe`));
    } catch {
      // Kernel thread or exited process.
    }
  }

  return observations;
}

function collectDarwinProcessObservations(): string[] {
  const myPid = process.pid;
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const args = uid !== null
    ? ['-U', String(uid), '-xww', '-o', 'pid=,command=']
    : ['-axww', '-o', 'pid=,command='];
  const stdout = execFileSync('ps', args, { encoding: 'utf8', timeout: 5_000 });
  const observations: string[] = [];
  for (const line of stdout.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number.parseInt(match[1]!, 10);
    if (pid === myPid) continue;
    observations.push(match[2]!);
  }
  return observations;
}

async function collectWindowsProcessObservations(): Promise<string[]> {
  const processes = [...(await getAllProcessInfosWindows()).values()];
  // Windows can keep the whole list or single command lines to itself, and a version that runs unseen would be removed.
  const complete = processes.some(({ pid }) => pid === process.pid)
    && !processes.some(({ name, cmd }) => !cmd && isWindowsHappyHostProcessCandidate(name));
  if (!complete) throw new Error('PiggerCode could not list the running programs');
  return processes.flatMap(({ pid, cmd }) => (pid === process.pid || !cmd ? [] : [cmd]));
}

async function collectProcessObservations(platform: NodeJS.Platform): Promise<string[]> {
  if (platform === 'linux') {
    return collectLinuxProcessObservations();
  }
  if (platform === 'darwin') {
    return collectDarwinProcessObservations();
  }
  return await collectWindowsProcessObservations();
}

export async function resolveActiveCliPayloadVersionIds(params: Readonly<{
  channel: PublicReleaseRingId;
  orderedVersionIdsNewestFirst: readonly string[];
  processEnv?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
}>): Promise<string[]> {
  const processEnv = params.processEnv ?? process.env;
  const platform = params.platform ?? process.platform;
  const layout = resolveFirstPartyInstallLayout({
    componentId: 'happier-cli',
    channel: params.channel,
    processEnv,
  });

  const protectedSet = new Set<string>(
    collectConfigReferencedManagedCliVersionIds({
      channel: params.channel,
      homeDir: params.homeDir,
      processEnv,
      platform,
    }),
  );

  const prefixes = collectVersionsDirPrefixes(layout.versionsDir, platform);
  if (prefixes.length === 0 || params.orderedVersionIdsNewestFirst.length === 0) {
    return [...protectedSet];
  }

  const rawObservations = await collectProcessObservations(platform);
  const normalizedObservations = rawObservations.map((obs) => normalizeSearchText(obs, platform));

  for (const versionId of params.orderedVersionIdsNewestFirst) {
    if (protectedSet.has(versionId)) continue;
    const normVer = normalizeSearchText(versionId, platform);
    if (!normVer) continue;

    let active = false;
    for (const prefix of prefixes) {
      const needleWithSlash = `${prefix}${normVer}/`;
      const exactBinary = `${prefix}${normVer}`;
      for (const obs of normalizedObservations) {
        if (obs.includes(needleWithSlash) || obs === exactBinary || obs.endsWith(` ${exactBinary}`)) {
          active = true;
          break;
        }
      }
      if (active) break;
    }

    if (active) {
      protectedSet.add(versionId);
    }
  }

  return [...protectedSet];
}
