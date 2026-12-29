import type { ActionInputFieldHint } from './actionSpecs.js';

export type EffectiveActionInputField = ActionInputFieldHint & Readonly<{
  visible: boolean;
  required: boolean;
  disabled: boolean;
}>;

