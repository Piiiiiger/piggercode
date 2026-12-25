import { isCuratedClaudeModelId } from '@/backends/claude/utils/claudeEffort';

import {
  resolveClaudeEffortLevelsFromModelDescriptor,
  resolveClaudeModelCatalog,
} from './resolveClaudeModelCatalog';

/**
 * The effort tiers the Anthropic Models API reports for a model PiggerCode does not curate, or
 * undefined for a curated one, whose tiers the static effort table owns. Empty when the model
 * reports none or the lookup cannot place it: the account turned model lookups off, its list does
 * not have the model, or the list could not be fetched (the catalog logs that). The lookup honors
 * the account's dynamic-model-probe setting and caches per credential identity; pass the
 * environment the model will run with, so the lookup uses the same credentials.
 */
export async function resolveClaudeReportedEffortLevels(params: Readonly<{
  modelId: string;
  timeoutMs: number;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  processEnv?: NodeJS.ProcessEnv;
}>): Promise<readonly string[] | undefined> {
  if (isCuratedClaudeModelId(params.modelId)) return undefined;
  const models = await resolveClaudeModelCatalog({
    timeoutMs: params.timeoutMs,
    accountSettings: params.accountSettings,
    ...(params.processEnv ? { processEnv: params.processEnv } : {}),
  });
  return resolveClaudeEffortLevelsFromModelDescriptor(models.find((candidate) => candidate.id === params.modelId) ?? null);
}
