import { z } from 'zod';

export const ACTION_IDS = [
  // Action discovery
  'action.spec.search',
  'action.spec.get',
  'action.options.resolve',
  // Session lifecycle / navigation
  'session.open',
  'session.fork',
  'session.rollback',
  'session.handoff',
  'session.spawn_new',
  'session.spawn_picker',
  // Local inventory + discovery
  'paths.list_recent',
  'machines.list',
  'servers.list',
  // Machines
  'machine.command.run',
  'agents.backends.list',
  'agents.models.list',
  'agents.session_modes.list',
  'agents.config_options.list',
  'sessions.spawn.profiles.list',
  'sessions.spawn.connected_services.list',
  // Session messaging
  'session.message.send',
  // Session control plane (CLI/MCP)
  'session.stop',
  'session.title.set',
  'session.model.set',
  'session.permission_mode.set',
  'session.archive',
  'session.unarchive',
  'session.status.get',
  'session.work_state.get',
  'session.goal.get',
  'session.goal.set',
  'session.goal.clear',
  'session.terminalComposer.clear',
  'session.pendingInput.interruptAndRun',
  'session.usageLimit.waitResume.enable',
  'session.usageLimit.waitResume.cancel',
  'session.usageLimit.checkNow',
  'session.usageLimit.consumeResetCredit',
  'session.vendor_plugin_catalog.list',
  'session.skill_catalog.list',
  'session.history.get',
  'session.transcript.get',
  'session.events.get',
  'session.wait.idle',
  // Intent start actions (first-class)
  'review.start',
  'subagents.plan.start',
  'subagents.delegate.start',
  // Execution runs control plane (RPC-backed)
  'execution.run.start',
  'execution.run.list',
  'execution.run.get',
  'execution.run.send',
  'execution.run.stop',
  'execution.run.action',
  'execution.run.wait',
  // Session listing
  'session.list',
  'session.activity.get',
  'session.messages.recent.get',
  // Session permissions
  'session.permission.respond',
  'session.user_action.answer',
  'session.mode.set',
  // UI companion controls
  'ui.pet.choose',

  // Prompt library / external prompt assets
  'prompt_doc.update',
  'prompt_bundle.update',
  'prompt_asset.export',
  'prompt_registry.install',

  // Action approvals (approval queue)
  'approval.request.create',
  'approval.request.decide',
] as const;

export const ActionIdSchema = z.enum(ACTION_IDS);
export type ActionId = z.infer<typeof ActionIdSchema>;

const LEGACY_ACTION_ID_ALIASES: Readonly<Record<string, ActionId>> = Object.freeze({
  'plan.start': 'subagents.plan.start',
  'delegate.start': 'subagents.delegate.start',
});

export function normalizeLegacyActionId(value: string): string {
  return LEGACY_ACTION_ID_ALIASES[value] ?? value;
}
