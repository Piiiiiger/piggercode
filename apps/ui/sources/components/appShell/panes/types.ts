import type * as React from 'react';

export type PaneScopeId = string;

export type PaneDriver = Readonly<{
    scopeId: PaneScopeId;
    renderActionRail?: (ctx: Readonly<{ scopeId: PaneScopeId }>) => React.ReactNode;
    renderRightPane?: (ctx: Readonly<{ scopeId: PaneScopeId }>) => React.ReactNode;
    renderDetailsPane?: (ctx: Readonly<{ scopeId: PaneScopeId }>) => React.ReactNode;
    renderBottomPane?: (ctx: Readonly<{ scopeId: PaneScopeId }>) => React.ReactNode;
}>;
