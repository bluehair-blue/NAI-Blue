/**
 * Thin React hook subscribing to the module-owned Phase 8 `ProductionScheduler`
 * for the active backend mode (`real` or `mock`).
 */

import { useSyncExternalStore } from 'react'
import { useWorkbenchBackend } from '@/composition-root/workbench-backend-provider'
import { getProductionScheduler } from '@/services/production/production-runtime'
import type { ProductionScheduler, ProductionSchedulerSnapshot } from '@/services/production/production-scheduler'

export function useProductionRuntime(): {
    readonly scheduler: ProductionScheduler
    readonly snapshot: ProductionSchedulerSnapshot
} {
    const backend = useWorkbenchBackend()
    const scheduler = getProductionScheduler(backend.mode)
    const snapshot = useSyncExternalStore(
        scheduler.subscribe,
        scheduler.getSnapshot,
        scheduler.getSnapshot,
    )
    return { scheduler, snapshot }
}
