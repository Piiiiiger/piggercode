import { SessionPaneLazyLoader } from './SessionPaneLazyLoader';

import type { SessionProjectMapViewProps } from '@/components/projectMap/SessionProjectMapView';
import type { SessionCommitDetailsViewProps } from '@/components/sessions/files/views/SessionCommitDetailsView';
import type { SessionFileDetailsViewProps } from '@/components/sessions/files/views/SessionFileDetailsView';
import type { SessionScmStashDetailsViewProps } from '@/components/sessions/files/views/SessionScmStashDetailsView';
import type { SessionReviewDetailsViewProps } from '@/components/sessions/reviews/SessionReviewDetailsView';


const loadSessionFileDetailsView = async () => (await import('@/components/sessions/files/views/SessionFileDetailsView')).SessionFileDetailsView;

export function SessionFileDetailsViewForPanel(props: SessionFileDetailsViewProps) {
    return <SessionPaneLazyLoader testID="session-file-details-loading" load={loadSessionFileDetailsView} props={props} />;
}

const loadSessionCommitDetailsView = async () => (await import('@/components/sessions/files/views/SessionCommitDetailsView')).SessionCommitDetailsView;

export function SessionCommitDetailsViewForPanel(props: SessionCommitDetailsViewProps) {
    return <SessionPaneLazyLoader testID="session-commit-details-loading" load={loadSessionCommitDetailsView} props={props} />;
}

const loadSessionReviewDetailsView = async () => (await import('@/components/sessions/reviews/SessionReviewDetailsView')).SessionReviewDetailsView;

export function SessionReviewDetailsViewForPanel(props: SessionReviewDetailsViewProps) {
    return <SessionPaneLazyLoader testID="session-review-details-loading" load={loadSessionReviewDetailsView} props={props} />;
}

const loadSessionScmStashDetailsView = async () => (await import('@/components/sessions/files/views/SessionScmStashDetailsView')).SessionScmStashDetailsView;

export function SessionScmStashDetailsViewForPanel(props: SessionScmStashDetailsViewProps) {
    return <SessionPaneLazyLoader testID="session-scm-stash-details-loading" load={loadSessionScmStashDetailsView} props={props} />;
}

const loadSessionProjectMapView = async () => (await import('@/components/projectMap/SessionProjectMapView')).SessionProjectMapView;

export function SessionProjectMapViewForPanel(props: SessionProjectMapViewProps) {
    return <SessionPaneLazyLoader testID="session-project-map-details-loading" load={loadSessionProjectMapView} props={props} />;
}
