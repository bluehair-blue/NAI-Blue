import { useSyncExternalStore } from 'react'
import {
    styleLabWorkbenchRuntime,
    type StyleLabWorkbenchSnapshot,
} from '@/services/style-lab/style-lab-workbench-runtime'

export function useStyleLabWorkbenchRuntime(): {
    readonly runtime: typeof styleLabWorkbenchRuntime
    readonly snapshot: StyleLabWorkbenchSnapshot
} {
    const snapshot = useSyncExternalStore(
        styleLabWorkbenchRuntime.subscribe,
        styleLabWorkbenchRuntime.getSnapshot,
        styleLabWorkbenchRuntime.getSnapshot,
    )
    return { runtime: styleLabWorkbenchRuntime, snapshot }
}
