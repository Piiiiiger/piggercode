import { type BackendTargetRefV1 } from '../backendTargets/backendTargetRef.js';

type ExecutionRunsGuidanceIntentV1 = 'review' | 'plan' | 'delegate';

export type ExecutionRunsGuidanceEntryV1 = Readonly<{
  id: string;
  title?: string;
  description: string;
  enabled?: boolean;
  suggestedIntent?: ExecutionRunsGuidanceIntentV1;
  suggestedBackendTarget?: BackendTargetRefV1;
  suggestedModelId?: string;
  exampleToolCalls?: readonly string[];
}>;
