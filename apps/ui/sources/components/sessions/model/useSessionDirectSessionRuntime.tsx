import * as React from 'react';

import {
    type UseDirectSessionRuntimeResult,
} from './useDirectSessionRuntime';

const SessionDirectSessionRuntimeContext = React.createContext<UseDirectSessionRuntimeResult | null>(null);

export function SessionDirectSessionRuntimeProvider(props: Readonly<{
    value: UseDirectSessionRuntimeResult;
    children: React.ReactNode;
}>) {
    return (
        <SessionDirectSessionRuntimeContext.Provider value={props.value}>
            {props.children}
        </SessionDirectSessionRuntimeContext.Provider>
    );
}
