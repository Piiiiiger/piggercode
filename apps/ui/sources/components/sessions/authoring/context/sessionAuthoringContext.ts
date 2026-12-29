import type { SessionAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraft';
import type { NewSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';

export type NewSessionAuthoringSubmissionMode = 'launch' | 'createAutomation' | 'editAutomation';
export type NewSessionSubmitAccessibilityLabelKey =
    | 'automations.create.createButtonTitle'
    | 'automations.edit.saveAutomationLabel';

export type NewSessionAuthoringContext = Readonly<{
    kind: 'newSession';
    draft: SessionAuthoringDraft;
    effectiveAutomationDraft: NewSessionAutomationDraft;
    showAutomationActionChips: boolean;
    canSubmit: boolean;
    submissionMode: NewSessionAuthoringSubmissionMode;
    submitAccessibilityLabelKey?: NewSessionSubmitAccessibilityLabelKey;
}>;
