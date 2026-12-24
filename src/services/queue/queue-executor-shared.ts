/**
 * Execution steps shared by the durable Main and Scene executors. Each executor
 * still owns its ordering, transport call and output commit.
 */
import { hashGenerationSemanticIntent } from '@/application/generation/plan-generation'
import { ProviderResultSpoolError, type ProviderResultSpool } from '@/application/generation/provider-result-spool'
import { enqueueR2Release } from '@/application/r2/enqueue-r2-release'
import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import { assertAnlasCostConsentAllows, type AnlasCostConsentSnapshot } from '@/domain/queue/anlas-cost-consent'
import type { SpoolReceipt } from '@/domain/queue/provider-result'
import type { GenerationJob, QueueArtifactReference } from '@/domain/queue/types'
import { calculateGenerationParamsAnlasCost, resolveAnlasPricingBasis } from '@/lib/anlas-calculator'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { projectMainGenerationSemantic } from '@/services/generation/main-generation-semantic'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import {
    CURRENT_NAI_PAYLOAD_BUILDER_REVISION,
    type queryNaiGenerationCompatibility,
} from '@/services/nai/compatibility'
import { CURRENT_NAI_MODEL_CATALOG_REVISION } from '@/services/nai/model-catalog'
import type { GenerationParams } from '@/services/novelai-types'
import { OutputWriterError, type OutputWriteResult } from '@/services/output/output-writer'
import { notifyImageIndexChanged } from '@/services/workbench/image-index-events'
import { QueueExecutionError, type QueueExecutorContext } from './durable-queue-coordinator'
import type { RuntimeMainQueueDependencies } from './main-queue-runtime-dependencies'
import {
    assertProviderEnvelopeMatchesExecution,
    providerResourceBindings,
    writeSpooled,
    type SpooledProviderResult,
} from './provider-safe-image-dispatch'
import type { QueueArtifactRegistration } from './queue-artifact-lineage'
import { createSerializedProgressReporter } from './serialized-progress-reporter'

export type QueueLane = 'Main' | 'Scene'

const WRITE_SPOOLED_OPERATION: Readonly<Record<QueueLane, string>> = {
    Main: 'queue.main.write-spooled',
    Scene: 'queue.scene.write-spooled',
}

type NaiCompatibility = ReturnType<typeof queryNaiGenerationCompatibility>
type R2ReleaseSnapshot = NonNullable<Parameters<typeof enqueueR2Release>[0]['snapshot']>

export function decodeImageBytes(imageData: string): Uint8Array {
    const encoded = imageData.replace(/^data:image\/[^;]+;base64,/, '')
    const binary = atob(encoded)
    return Uint8Array.from(binary, character => character.charCodeAt(0))
}

export function encodeImageBytes(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
}

export function isReservedOutputCollision(error: unknown): boolean {
    return error instanceof OutputWriterError
        && (error.message.includes('already exists')
            || error.message.includes('already being written')
            || error.message.includes('changed before commit')
            || error.message.includes('reservation does not match'))
}

/** Returns a kept Provider result to the queue so a later run can store it without a new charge. */
export async function requeueSpooledResult(
    lane: QueueLane,
    context: QueueExecutorContext,
    jobId: string,
    error: unknown,
    stage: string,
    pauseReason: NonNullable<Parameters<QueueExecutorContext['requeueSpooledResult']>[0]>['pauseReason'],
): Promise<void> {
    const diagnosticEventId = reportDiagnostic(error, {
        operation: WRITE_SPOOLED_OPERATION[lane], stage, jobId,
    }).eventId
    await context.requeueSpooledResult({ diagnosticEventId, pauseReason })
}

export function assertExecutableCompatibility(compatibility: NaiCompatibility): void {
    if (compatibility.status === 'known-divergence' || compatibility.status === 'unsupported') {
        throw new QueueExecutionError(
            'compatibility',
            `NovelAI compatibility profile cannot execute: ${compatibility.compatibilityProfileId}`,
        )
    }
}

export async function assertQueueProviderEnvelope(
    lane: QueueLane,
    job: GenerationJob,
    context: QueueExecutorContext,
    execution: {
        readonly params: GenerationParams
        readonly imageFormat: 'png' | 'webp'
        readonly streaming: boolean
        readonly compatibility: NaiCompatibility
    },
): Promise<void> {
    const { params, imageFormat, streaming, compatibility } = execution
    try {
        assertProviderEnvelopeMatchesExecution(
            job.snapshot.providerExecutionEnvelope,
            context,
            {
                payloadBuilderRevision: CURRENT_NAI_PAYLOAD_BUILDER_REVISION,
                modelCatalogRevision: CURRENT_NAI_MODEL_CATALOG_REVISION,
                compatibilityProfileId: compatibility.compatibilityProfileId,
                action: compatibility.action,
                responseMode: streaming ? 'streaming' : 'standard',
                semanticIntentHash: hashGenerationSemanticIntent(
                    projectMainGenerationSemantic(params, imageFormat),
                ),
                queueResourceBindings: providerResourceBindings(job.snapshot.resources),
            },
        )
    } catch (error) {
        if (context.providerAttempt.providerEvidence?.dispatchState === 'result-spooled') {
            await requeueSpooledResult(lane, context, job.id, error, 'execution-envelope', 'compatibility')
        }
        throw error
    }
}

export function assertQueueCostConsent(
    context: QueueExecutorContext,
    params: GenerationParams,
    costConsent: AnlasCostConsentSnapshot | undefined,
): void {
    try {
        if (context.activeCredentialsAreOpus === undefined) {
            throw new Error('Queue credential pricing authority is unavailable')
        }
        const pricingBasis = resolveAnlasPricingBasis({
            model: params.model,
            activeCredentialsAreOpus: context.activeCredentialsAreOpus,
            v5OpusAllowanceAvailable: context.v5OpusAllowanceAvailable,
        })
        if (costConsent?.pricingBasis !== pricingBasis) {
            throw new Error('Queue credential pricing changed after approval')
        }
        assertAnlasCostConsentAllows(costConsent, calculateGenerationParamsAnlasCost(params, pricingBasis, context.v5OpusAllowanceAvailable))
    } catch {
        throw new QueueExecutionError('fatal', 'Anlas cost consent is no longer valid before Provider dispatch')
    }
}

export function createQueueStreamProgress(
    context: QueueExecutorContext,
    steps: number,
    onStream?: (progress: number, previewImage: string | undefined) => void,
) {
    const reporter = createSerializedProgressReporter(context.updateProgress)
    return {
        flush: () => reporter.flush(),
        onProgress(progress: number, previewImage?: string): void {
            if (context.canCommit()) context.reportPreview?.(previewImage)
            onStream?.(progress, context.canCommit() ? previewImage : undefined)
            reporter.enqueue('stream', Math.min(steps, Math.round(steps * progress / 100)), steps)
        },
    }
}

/** Returns the already stored Provider result, or null when this run has to dispatch. */
export function reusableSpooledResult(lane: QueueLane, context: QueueExecutorContext): SpooledProviderResult | null {
    const evidence = context.providerAttempt.providerEvidence
    if (evidence?.dispatchState === 'result-spooled' && evidence.spoolReceipt !== null) {
        return { receipt: evidence.spoolReceipt }
    }
    if (context.executionMode === 'storage-only') {
        throw new QueueExecutionError('fatal', `Storage-only ${lane} execution has no verified spool receipt`)
    }
    return null
}

export async function readSpooledResultBytes(
    lane: QueueLane,
    job: GenerationJob,
    context: QueueExecutorContext,
    spool: ProviderResultSpool,
    receipt: SpoolReceipt,
): Promise<Uint8Array> {
    return writeSpooled(spool, receipt).catch(async error => {
        const diagnosticEventId = reportDiagnostic(error, {
            operation: WRITE_SPOOLED_OPERATION[lane], stage: 'storage', jobId: job.id,
        }).eventId
        if (error instanceof ProviderResultSpoolError) {
            await context.recordProviderTransition({
                dispatchState: 'result-lost',
                providerOutcome: 'succeeded',
                billingRisk: 'confirmed',
                responseDigest: receipt.sha256,
                spoolReceipt: null,
            }, { diagnosticEventId, blockReason: 'provider-result-lost' })
            throw error
        }
        await context.requeueSpooledResult({ diagnosticEventId, pauseReason: 'local-io' })
        throw error
    })
}

/** Returns null when the request was cancelled; any other missing image is a failure. */
export function requireTransportImage<T extends { success: boolean; imageData?: string; termination?: string }>(
    lane: QueueLane,
    result: T,
): (T & { imageData: string }) | null {
    if (result.success && result.imageData) return result as T & { imageData: string }
    if (result.termination === 'cancelled') return null
    if (result.termination === 'timeout') {
        throw new QueueExecutionError('timeout', `${lane} generation reached its bounded timeout`)
    }
    throw new QueueExecutionError('decode', `${lane} generation returned no decodable image`)
}

export function queueOutputIdentity(jobId: string, digest: QueueArtifactReference['digest'], mimeType: string) {
    const artifactReference: QueueArtifactReference = {
        kind: 'output-writer',
        artifactId: `artifact:${jobId}`,
        digest,
        mimeType,
    }
    return { transactionId: `queue-${sha256Utf8(jobId).slice(0, 48)}`, artifactReference }
}

export function refreshedAnlasSlot(context: QueueExecutorContext): 1 | 2 {
    return context.tokenSlotId === 'slot-2' ? 2 : 1
}

/**
 * Registers a committed output in the image index so Library and folder views see it
 * without a rescan. The output is already durable: an index failure is reported, never thrown.
 */
export async function ingestCommittedQueueOutput(output: OutputWriteResult, input: {
    readonly jobId: string
    readonly artifactId: string
    readonly folderId: string
    readonly sceneId: string | null
    readonly filePath: string
    readonly fileSize: number
    readonly contentSha256: string | null
    readonly production: { readonly runId?: string; readonly jobKey?: string } | undefined
    readonly imageFormat: 'png' | 'webp'
    readonly prompt: string
    readonly params: GenerationParams
    readonly base64Body: string
}): Promise<void> {
    try {
        const { params, sceneId, folderId } = input
        const productionRunId = input.production?.runId ?? null
        const productionJobKey = input.production?.jobKey ?? null
        const nowMs = Date.now()
        const parsedParamsJson = JSON.stringify({
            model: params.model,
            width: params.width,
            height: params.height,
            steps: params.steps,
            cfgScale: params.cfg_scale,
            cfgRescale: params.cfg_rescale,
            sampler: params.sampler,
            noiseSchedule: params.scheduler,
            variety: params.variety,
            qualityPreset: params.qualityPreset,
            promptMode: params.promptMode,
            transparentBackground: params.transparentBackground,
            ucPreset: params.ucPreset,
            seed: params.seed,
        })
        const ingested = await getRuntimeImageIndex().ingestGeneratedImage({
            id: `img:${input.artifactId}`,
            folderId,
            sceneIds: sceneId === null ? [] : [sceneId],
            fileName: output.fileName || input.filePath.split(/[\\/]/).pop() || `${input.jobId}.${input.imageFormat}`,
            filePath: input.filePath,
            fileSize: input.fileSize,
            mtimeMs: nowMs,
            createdAt: nowMs,
            width: params.width,
            height: params.height,
            format: input.imageFormat,
            contentSha256: input.contentSha256,
            seed: params.seed,
            model: params.model,
            prompt: input.prompt,
            negativePrompt: params.negative_prompt ?? '',
            parsedParamsJson,
            rawFormat: input.imageFormat,
            source: 'generated',
            productionRunId,
            productionJobKey,
            excluded: false,
            seen: false,
            favorite: false,
            sidecarPath: output.sidecarFile?.displayPath ?? null,
            artifactId: input.artifactId,
            sourceJobId: input.jobId,
        }, input.base64Body)
        notifyImageIndexChanged({
            sceneId,
            folderId,
            imageId: ingested.id,
            productionRunId,
            productionJobKey,
        })
    } catch (error) {
        reportDiagnostic(error, {
            operation: 'image-index.ingest-generated',
            stage: 'post-commit',
            jobId: input.jobId,
        })
    }
}

export async function enqueueQueueR2Release(
    snapshot: R2ReleaseSnapshot,
    record: QueueArtifactRegistration['record'],
    output: OutputWriteResult,
    dependencies: RuntimeMainQueueDependencies['r2Release'],
): Promise<void> {
    let sidecar: Parameters<typeof enqueueR2Release>[0]['sidecar']
    if (snapshot.profile.publicMode === 'private') {
        if (!output.sidecarFile || record.sidecar === null) {
            throw new Error('Private R2 release output is missing committed sidecar authority')
        }
        sidecar = {
            file: record.sidecar.file,
            localPath: output.sidecarFile.displayPath,
            digest: record.sidecar.digest as `sha256:${string}`,
            size: record.sidecar.size!,
        }
    }
    await enqueueR2Release({
        snapshot,
        readiness: 'ready',
        artifact: record,
        originalLocalPath: output.file.displayPath,
        ...(sidecar === undefined ? {} : { sidecar }),
    }, dependencies)
}

/** Legacy profile upload after a durable save; reports problems and returns true only when uploaded. */
export async function runLegacyR2Release(
    release: RuntimeMainQueueDependencies['legacyR2Release'],
    request: Parameters<RuntimeMainQueueDependencies['legacyR2Release']>[0],
): Promise<boolean> {
    try {
        const { status } = await release(request)
        if (status !== 'uploaded' && status !== 'queued') {
            reportDiagnostic(new Error(`Generated R2 release did not complete: ${status}`), {
                operation: 'r2.generated-release',
                stage: status,
                jobId: request.sourceJobId,
            })
        }
        return status === 'uploaded'
    } catch (error) {
        reportDiagnostic(error, {
            operation: 'r2.generated-release',
            stage: 'upload',
            jobId: request.sourceJobId,
        })
        return false
    }
}
