import { parseBooleanEnv, type FeatureId } from '@piggercode/protocol';

type FeatureLocalPolicyResolver = (env: NodeJS.ProcessEnv) => boolean;

const LOCAL_POLICY_BY_FEATURE: Readonly<Partial<Record<FeatureId, FeatureLocalPolicyResolver>>> = {
  automations: (env) => parseBooleanEnv(env.PIGGERCODE_FEATURE_AUTOMATIONS__ENABLED, true),
  bugReports: (env) => parseBooleanEnv(env.PIGGERCODE_FEATURE_BUG_REPORTS__ENABLED, true),
  'execution.runs': (env) => parseBooleanEnv(env.PIGGERCODE_FEATURE_EXECUTION_RUNS__ENABLED, true),
  voice: (env) => parseBooleanEnv(env.PIGGERCODE_FEATURE_VOICE__ENABLED, true),
  connectedServices: (env) => parseBooleanEnv(env.PIGGERCODE_FEATURE_CONNECTED_SERVICES__ENABLED, true),
  'connectedServices.quotas': (env) => parseBooleanEnv(env.PIGGERCODE_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED, true),
};

export function resolveCliLocalFeaturePolicyEnabled(featureId: FeatureId, env: NodeJS.ProcessEnv): boolean {
  const resolver = LOCAL_POLICY_BY_FEATURE[featureId];
  if (!resolver) return true;
  return resolver(env);
}
