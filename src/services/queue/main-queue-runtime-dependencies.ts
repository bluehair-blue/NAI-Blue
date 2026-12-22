import type { MainQueuePresentationPort } from '@/application/generation/main-queue-presentation-port'
import type { MainBatchPlannerPort } from '@/application/generation/plan-main-batch'
import type { PreparedMainGeneration } from '@/services/generation/main-generation-plan'
import type { NaiProviderFaultInjector } from '@/services/nai/transport-types'
import type { ProviderResultSpool } from '@/application/generation/provider-result-spool'
import type { OutputReservationFolderBinding } from '@/domain/queue/types'
import type {
    OutputWriterDestination,
} from '@/services/output/output-writer'
import type {
    ExactOutputCommitSetAllocation,
    GenerationOutputClaimPlan,
} from '@/services/output/generation-output-commit-set'
import type { OutputNamingRule } from '@/domain/image-output/output-naming'
import type { PlannedOutputCollisionPolicy } from '@/services/output/filename-policy'
import type { PlanR2ReleaseDependencies } from '@/application/r2/plan-r2-release'
import type { EnqueueR2ReleasePort } from '@/application/r2/enqueue-r2-release'

export interface OutputCommitSetPlanningRequest {
    readonly destination: OutputWriterDestination
    readonly claimPlan: GenerationOutputClaimPlan
    readonly collisionPolicy: PlannedOutputCollisionPolicy
    /** Scene sequence rule; the planner reads the directory to find the next number. */
    readonly sequence?: { readonly rule: OutputNamingRule; readonly issued: number }
    /** Explicit user choice to replace a same-named image that is already saved. */
    readonly replaceExisting?: boolean
    readonly directoryAuthorityId: string
    readonly folderBinding: OutputReservationFolderBinding
    readonly reservationIdentity: {
        readonly reservationId: string
        readonly batchId: string
        readonly jobId: string
    }
}

export interface PlannedOutputCommitSet extends ExactOutputCommitSetAllocation {
    readonly directoryIdentity: `sha256:${string}`
    /** Ephemeral GUI preview from the same resolved directory; never added to a reservation snapshot. */
    readonly imageDisplayPath?: string
}

export interface OutputReservationPlanningPort {
    getCurrentFolderBinding(): OutputReservationFolderBinding | null
    getAuthoritativeFolderBinding(workspaceId: string): Promise<OutputReservationFolderBinding | null>
    planBatch(requests: readonly OutputCommitSetPlanningRequest[]): Promise<readonly PlannedOutputCommitSet[]>
}

export interface RuntimeMainQueueDependencies {
    readonly planner: MainBatchPlannerPort<PreparedMainGeneration>
    readonly presentation: MainQueuePresentationPort
    readonly providerResultSpool: ProviderResultSpool
    readonly outputReservations: OutputReservationPlanningPort
    readonly r2Planning: PlanR2ReleaseDependencies
    readonly r2Release: EnqueueR2ReleasePort
    /** Transitional Phase 7A seam; 7C replaces blocking release with durable enqueue. */
    readonly legacyR2Release: typeof import('@/services/r2/generated-release')['releaseGeneratedOutputToR2']
    readonly legacyR2Cleanup: typeof import('@/services/r2/generated-release')['discardGeneratedProviderOriginal']
    /** Phase 3 tests inject failures here; production composition leaves it absent. */
    readonly faultInjector?: NaiProviderFaultInjector
}

let runtimeMainQueueDependencies: RuntimeMainQueueDependencies | null = null

/**
 * Composition Root supplies the Main Planner bridge and result projector used
 * by both enqueue and execution modules. Centralizing this registry prevents
 * either infrastructure half from importing Zustand while preserving one
 * application-session dependency set.
 */
export function configureRuntimeMainQueueDependencies(
    dependencies: RuntimeMainQueueDependencies,
): void {
    runtimeMainQueueDependencies = dependencies
}

export function getRuntimeMainQueueDependencies(): RuntimeMainQueueDependencies {
    if (runtimeMainQueueDependencies === null) {
        throw new Error('Main Queue dependencies are not configured')
    }
    return runtimeMainQueueDependencies
}

export function resetRuntimeMainQueueDependenciesForTests(): void {
    runtimeMainQueueDependencies = null
}
