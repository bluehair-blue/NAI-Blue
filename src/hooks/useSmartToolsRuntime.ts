import { useSyncExternalStore } from 'react'
import {
    smartToolsRuntime,
    type SmartToolsRuntimeSnapshot,
} from '@/services/smart-tools-runtime'

export function useSmartToolsRuntime(): {
    readonly runtime: typeof smartToolsRuntime
    readonly snapshot: SmartToolsRuntimeSnapshot
} {
    const snapshot = useSyncExternalStore(
        smartToolsRuntime.subscribe,
        smartToolsRuntime.getSnapshot,
        smartToolsRuntime.getSnapshot,
    )
    return { runtime: smartToolsRuntime, snapshot }
}
