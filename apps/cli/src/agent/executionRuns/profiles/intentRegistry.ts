import type { ExecutionRunStartIntent } from '@piggercode/protocol';

import type { ExecutionRunIntentProfile } from './ExecutionRunIntentProfile';
import { ReviewProfile } from './review/ReviewProfile';
import { PlanProfile } from './plan/PlanProfile';
import { DelegateProfile } from './delegate/DelegateProfile';

const PROFILES: Record<ExecutionRunStartIntent, ExecutionRunIntentProfile> = {
  review: ReviewProfile,
  plan: PlanProfile,
  delegate: DelegateProfile,
};

export function resolveExecutionRunIntentProfile(intent: ExecutionRunStartIntent): ExecutionRunIntentProfile {
  return PROFILES[intent];
}
