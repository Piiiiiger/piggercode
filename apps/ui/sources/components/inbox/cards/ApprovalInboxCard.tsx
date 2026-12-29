import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';
import { describeApprovalRequest, type ApprovalRequestContext } from '@/components/inbox/approvals/describeApprovalRequest';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';

export const ApprovalInboxCard = React.memo((props: Readonly<{
  artifact: DecryptedArtifact;
  sessionContext?: ApprovalRequestContext | null;
  onPress: () => void;
  showDivider?: boolean;
  density?: 'comfortable' | 'cozy' | 'compact' | 'tight';
}>): React.ReactElement => {
  const { theme } = useUnistyles();

  const title = props.artifact.header?.title ?? props.artifact.title ?? t('approvals.title');
  const subtitle = describeApprovalRequest(props.artifact, props.sessionContext).join('\n');

  return (
    <Item
      testID={`inbox.approval.${props.artifact.id}`}
      title={title}
      subtitle={subtitle || undefined}
      subtitleLines={4}
      density={props.density ?? 'compact'}
      icon={<Icon name="warning-circle" size={18} color={theme.colors.status.error} />}
      onPress={props.onPress}
      showDivider={props.showDivider}
    />
  );
});

ApprovalInboxCard.displayName = 'ApprovalInboxCard';
