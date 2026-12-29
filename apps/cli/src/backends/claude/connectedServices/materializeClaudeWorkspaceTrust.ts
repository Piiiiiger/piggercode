import { dirname, join, resolve } from 'node:path';

import { writeJsonAtomic } from '@/utils/fs/writeJsonAtomic';
import { readClaudeRootConfigFile, resolveClaudeRootConfigPaths } from './claudeRootConfig';

type JsonObject = Record<string, unknown>;

type ClaudeWorkspaceTrustProjection = Readonly<{
  hasTrustDialogAccepted: true;
  hasCompletedProjectOnboarding?: true;
}>;

function readObject(value: unknown): JsonObject | null {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function readProjectTrustProjection(
  rootConfig: JsonObject,
  sessionDirectory: string,
): { hasExplicitTrustState: boolean; projection: ClaudeWorkspaceTrustProjection | null } {
  const projectConfig = readObject(readObject(rootConfig.projects)?.[sessionDirectory]);
  if (!projectConfig || typeof projectConfig.hasTrustDialogAccepted !== 'boolean') {
    return { hasExplicitTrustState: false, projection: null };
  }
  if (projectConfig.hasTrustDialogAccepted !== true) {
    return { hasExplicitTrustState: true, projection: null };
  }
  return {
    hasExplicitTrustState: true,
    projection: {
      hasTrustDialogAccepted: true,
      ...(projectConfig.hasCompletedProjectOnboarding === true ? { hasCompletedProjectOnboarding: true } : {}),
    },
  };
}

async function resolveWorkspaceTrustProjection(params: Readonly<{
  sourceEnv: NodeJS.ProcessEnv;
  sessionDirectory: string;
  targetDir: string;
}>): Promise<ClaudeWorkspaceTrustProjection | null> {
  const targetRoot = resolve(params.targetDir);
  for (const path of resolveClaudeRootConfigPaths(params.sourceEnv)) {
    if (dirname(path) === targetRoot) continue;
    const rootConfig = await readClaudeRootConfigFile(path);
    if (!rootConfig) continue;
    const { hasExplicitTrustState, projection } = readProjectTrustProjection(rootConfig, params.sessionDirectory);
    // The first of the user's configs that knows the folder decides, also when they declined to trust it.
    if (hasExplicitTrustState) return projection;
  }
  return null;
}

export async function materializeClaudeWorkspaceTrust(params: Readonly<{
  sourceEnv: NodeJS.ProcessEnv;
  targetDir: string;
  sessionDirectory?: string | null;
}>): Promise<void> {
  const sessionDirectory = typeof params.sessionDirectory === 'string' && params.sessionDirectory.trim().length > 0
    ? resolve(params.sessionDirectory.trim())
    : null;
  if (!sessionDirectory) return;

  const projection = await resolveWorkspaceTrustProjection({
    sourceEnv: params.sourceEnv,
    sessionDirectory,
    targetDir: params.targetDir,
  });
  if (!projection) return;

  const targetPath = join(params.targetDir, '.claude.json');
  const existingRoot = await readClaudeRootConfigFile(targetPath) ?? {};
  const existingProjects = readObject(existingRoot.projects) ?? {};
  await writeJsonAtomic(targetPath, {
    ...existingRoot,
    projects: {
      ...existingProjects,
      // What Claude has written about the folder (allowedTools, history, ...) stays.
      [sessionDirectory]: { ...readObject(existingProjects[sessionDirectory]), ...projection },
    },
  });
}
