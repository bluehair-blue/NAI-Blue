import { sha256Utf8 } from '@/domain/composition/canonical-serialize'
import type { GenerationJob, QueueArtifactReference } from '@/domain/queue/types'
import { ProviderResultSpoolError } from '@/application/generation/provider-result-spool'
import { reserveWildcardSequenceProposal } from '@/lib/fragment-processor'
import { createThumbnail } from '@/lib/image-utils'
import { executeNovelAIImageTransport } from '@/services/generation/novelai-image-transport'
import {
    CURRENT_NAI_PAYLOAD_BUILDER_REVISION,
    isSupportedNaiPayloadBuilderRevision,
    queryNaiGenerationCompatibility,
} from '@/services/nai/compatibility'
import { CURRENT_NAI_MODEL_CATALOG_REVISION } from '@/services/nai/model-catalog'
import { hashGenerationSemanticIntent } from '@/application/generation/plan-generation'
import { assertAnlasCostConsentAllows } from '@/domain/queue/anlas-cost-consent'
import { calculateGenerationParamsAnlasCost, resolveAnlasPricingBasis } from '@/lib/anlas-calculator'
import { projectMainGenerationSemantic } from '@/services/generation/main-generation-semantic'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { getRuntimeOutputWriter, OutputWriterError } from '@/services/output/output-writer'
import type { QueueExecutorContext } from './durable-queue-coordinator'
import { QueueExecutionError } from './durable-queue-coordinator'
import { decodeMainJobSnapshot } from './main-job-snapshot-codec'
import { getRuntimeMainQueueDependencies } from './main-queue-runtime-dependencies'
import {
    registerQueueArtifact,
    rollbackQueueArtifactRegistration,
    type QueueArtifactRegistration,
} from './queue-artifact-lineage'
import {
    getRuntimeQueueResourceMaterializer,
    hashQueueResourceBytes,
    hydrateGenerationParams,
} from './queue-resource-materializer'
import { createSerializedProgressReporter } from './serialized-progress-reporter'
import {
    DEFAULT_RIGHTS_OWNER,
    isRightsEffectiveDate,
    isRightsOwner,
} from '@/domain/workflow/bluehair-rights-policy'
import {
    assertProviderEnvelopeMatchesExecution,
    dispatchAndSpool,
    providerResourceBindings,
    writeSpooled,
    type SpooledProviderResult,
} from './provider-safe-image-dispatch'
import {
    markReservedQueueOutputConflict,
    preflightReservedQueueOutput,
} from './output-reservation-preflight'
import { enqueueR2Release } from '@/application/r2/enqueue-r2-release'
import { assertRequiredR2DispatchReady } from './required-r2-dispatch-readiness'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { notifyImageIndexChanged } from '@/services/workbench/image-index-events'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import type { OutputWriteResult } from '@/services/output/output-writer'
import type { GenerationParams } from '@/services/novelai-types'

function decodeImageBytes(imageData: string): Uint8Array {
    const encoded = imageData.replace(/^data:image\/[^;]+;base64,/, '')
    const binary = atob(encoded)
    return Uint8Array.from(binary, character => character.charCodeAt(0))
}

function encodeImageBytes(bytes: Uint8Array): string {
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary)
}

/**
 * Registers a committed Main output in the image index so Library and folder views see it
 * without a rescan. The output is already durable: an index failure is reported, never thrown.
 */
async function ingestCommittedMainOutput(output: OutputWriteResult, input: {
    readonly jobId: string
    readonly artifactId: string
    readonly folderId: string
    readonly imageFormat: 'png' | 'webp'
    readonly prompt: string
    readonly params: GenerationParams
    readonly fallbackByteSize: number
    readonly base64Body: string
}): Promise<void> {
    try {
        const { params } = input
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
            folderId: input.folderId,
            sceneIds: [],
            fileName: output.fileName || output.path.split(/[\\/]/).pop() || `${input.jobId}.${input.imageFormat}`,
            filePath: output.path,
            fileSize: output.finalImage?.byteSize ?? input.fallbackByteSize,
            mtimeMs: nowMs,
            createdAt: nowMs,
            width: params.width,
            height: params.height,
            format: input.imageFormat,
            contentSha256: null,
            seed: params.seed,
            model: params.model,
            prompt: input.prompt,
            negativePrompt: params.negative_prompt ?? '',
            parsedParamsJson,
            rawFormat: input.imageFormat,
            source: 'generated',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: false,
            favorite: false,
            sidecarPath: output.sidecarFile?.displayPath ?? null,
            artifactId: input.artifactId,
            sourceJobId: input.jobId,
        }, input.base64Body)
        notifyImageIndexChanged({
            sceneId: null,
            folderId: input.folderId,
            imageId: ingested.id,
            productionRunId: null,
            productionJobKey: null,
        })
    } catch (error) {
        reportDiagnostic(error, {
            operation: 'image-index.ingest-generated',
            stage: 'post-commit',
            jobId: input.jobId,
        })
    }
}

function isReservedOutputCollision(error: unknown): error is OutputWriterError {
    return error instanceof OutputWriterError
        && (error.message.includes('already exists')
            || error.message.includes('already being written')
            || error.message.includes('changed before commit')
            || error.message.includes('reservation does not match'))
}

/**
 * Depends on the immutable Main snapshot, Queue lease context, NAI transport,
 * OutputWriter transaction, and presentation port. It owns only durable job
 * execution and projection; planning, snapshot encoding, and enqueue remain in
 * the adapter so retries replay the persisted request without reading UI state.
 */
export async function executeMainQueueJob(job: GenerationJob, context: QueueExecutorContext): Promise<void> {
    const {
        presentation,
        providerResultSpool,
        faultInjector,
        legacyR2Release,
        legacyR2Cleanup,
    } = getRuntimeMainQueueDependencies()
    const payload = decodeMainJobSnapshot(job.snapshot)
    if (!isSupportedNaiPayloadBuilderRevision(payload.payloadBuilderRevision)) {
        throw new QueueExecutionError(
            'compatibility',
            `Unsupported Main payload builder revision: ${payload.payloadBuilderRevision}`,
        )
    }
    const params = await hydrateGenerationParams(payload, job.snapshot.resources, getRuntimeQueueResourceMaterializer())
    params.sourceJobId = job.id
    const streaming = payload.queueExecution.streaming && !payload.queueExecution.sourceEdit
    const compatibility = queryNaiGenerationCompatibility(
        params,
        payload.payloadBuilderRevision,
        streaming,
    )
    if (compatibility.status === 'known-divergence' || compatibility.status === 'unsupported') {
        throw new QueueExecutionError(
            'compatibility',
            `NovelAI compatibility profile cannot execute: ${compatibility.compatibilityProfileId}`,
        )
    }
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
                    projectMainGenerationSemantic(params, payload.mainWorkflow.imageFormat),
                ),
                queueResourceBindings: providerResourceBindings(job.snapshot.resources),
            },
        )
    } catch (error) {
        if (context.providerAttempt.providerEvidence?.dispatchState === 'result-spooled') {
            const diagnosticEventId = reportDiagnostic(error, {
                operation: 'queue.main.write-spooled', stage: 'execution-envelope', jobId: job.id,
            }).eventId
            await context.requeueSpooledResult({ diagnosticEventId, pauseReason: 'compatibility' })
        }
        throw error
    }
    if (job.snapshot.outputReservation !== undefined && context.executionMode === 'provider') {
        try {
            if (context.activeCredentialsAreOpus === undefined) {
                throw new Error('Queue credential pricing authority is unavailable')
            }
            const pricingBasis = resolveAnlasPricingBasis({
                model: params.model,
                activeCredentialsAreOpus: context.activeCredentialsAreOpus,
                v5OpusAllowanceAvailable: context.v5OpusAllowanceAvailable,
            })
            const costConsent = payload.mainWorkflow.costConsent
            if (costConsent?.pricingBasis !== pricingBasis) {
                throw new Error('Queue credential pricing changed after approval')
            }
            assertAnlasCostConsentAllows(costConsent, calculateGenerationParamsAnlasCost(params, pricingBasis, context.v5OpusAllowanceAvailable))
        } catch {
            throw new QueueExecutionError('fatal', 'Anlas cost consent is no longer valid before Provider dispatch')
        }
    }
    const outputReservation = await preflightReservedQueueOutput(job, context, {
        ...(payload.mainWorkflow.output.portableDirectory === undefined
            ? {}
            : { portableDirectory: payload.mainWorkflow.output.portableDirectory }),
        directory: payload.mainWorkflow.output.directory,
        useAbsolutePath: payload.mainWorkflow.output.useAbsolutePath,
        capabilityFallbackDirectory: payload.mainWorkflow.output.capabilityFallbackDirectory,
        workflowDefaultDirectory: 'NAI_Blue_Output',
        fileName: payload.mainWorkflow.output.fileName,
        extension: payload.mainWorkflow.imageFormat,
        collisionPolicy: payload.mainWorkflow.output.collisionPolicy,
    })
    // Reserve before transport so a stale immutable snapshot fails without a
    // provider call. Planned Main jobs run in ordinal order and commit their
    // distinct CAS proposals one at a time through this lease.
    const sequenceLease = reserveWildcardSequenceProposal(payload.mainWorkflow.sequenceCommitProposal)
    if (sequenceLease === null) {
        if (context.providerAttempt.providerEvidence?.dispatchState === 'result-spooled') {
            const diagnosticEventId = reportDiagnostic(new Error('Fragment sequence snapshot is stale'), {
                operation: 'queue.main.write-spooled', stage: 'sequence-reserve', jobId: job.id,
            }).eventId
            await context.requeueSpooledResult({ diagnosticEventId, pauseReason: 'fatal' })
        }
        throw new QueueExecutionError('fatal', 'Fragment sequence snapshot is stale before Main transport')
    }
    presentation.beginExecution()
    try {
        await context.updateProgress('transport', 0, Math.max(1, params.steps))
        const progressReporter = createSerializedProgressReporter(context.updateProgress)
        const onProgress = (progress: number, previewImage?: string): void => {
            if (context.canCommit()) context.reportPreview?.(previewImage)
                presentation.reportStreamProgress(
                    progress,
                    context.canCommit() ? previewImage : undefined,
                )
                progressReporter.enqueue(
                    'stream',
                    Math.min(params.steps, Math.round(params.steps * progress / 100)),
                    params.steps,
                )
            }
        let bytes: Uint8Array
        let sentPayloadSummary: string | undefined
        let encodedVibes: string[] | undefined
        if (job.snapshot.providerExecutionEnvelope !== undefined) {
            const currentEvidence = context.providerAttempt.providerEvidence
            let spooled: SpooledProviderResult
            if (currentEvidence?.dispatchState === 'result-spooled' && currentEvidence.spoolReceipt !== null) {
                spooled = { receipt: currentEvidence.spoolReceipt }
            } else {
                if (context.executionMode === 'storage-only') {
                    throw new QueueExecutionError('fatal', 'Storage-only Main execution has no verified spool receipt')
                }
                await assertRequiredR2DispatchReady(payload.mainWorkflow.r2Delivery)
                spooled = await dispatchAndSpool(
                    context,
                    params,
                    payload.mainWorkflow.imageFormat,
                    streaming,
                    providerResultSpool,
                    faultInjector,
                    onProgress,
                )
            }
            bytes = await writeSpooled(providerResultSpool, spooled.receipt).catch(async error => {
                const diagnosticEventId = reportDiagnostic(error, {
                    operation: 'queue.main.write-spooled',
                    stage: 'storage',
                    jobId: job.id,
                }).eventId
                if (error instanceof ProviderResultSpoolError) {
                    await context.recordProviderTransition({
                        dispatchState: 'result-lost',
                        providerOutcome: 'succeeded',
                        billingRisk: 'confirmed',
                        responseDigest: spooled.receipt.sha256,
                        spoolReceipt: null,
                    }, { diagnosticEventId, blockReason: 'provider-result-lost' })
                    throw error
                }
                await context.requeueSpooledResult({ diagnosticEventId, pauseReason: 'local-io' })
                throw error
            })
            sentPayloadSummary = spooled.sentPayloadSummary
            encodedVibes = spooled.encodedVibes
        } else {
            await assertRequiredR2DispatchReady(payload.mainWorkflow.r2Delivery)
            const result = await executeNovelAIImageTransport({
                token: context.token,
                params,
                imageFormat: payload.mainWorkflow.imageFormat,
                streaming,
                signal: context.signal,
                onProgress,
                faultInjector,
            })
            if (!result.success || !result.imageData) {
                if (result.termination === 'cancelled') return
                if (result.termination === 'timeout') {
                    throw new QueueExecutionError('timeout', 'Main generation reached its bounded timeout')
                }
                throw new QueueExecutionError('decode', 'Main generation returned no decodable image')
            }
            bytes = decodeImageBytes(result.imageData)
            sentPayloadSummary = result.sentPayloadSummary
            encodedVibes = result.encodedVibes
        }
        await progressReporter.flush()
        if (!context.canCommit()) return

        const encodedImage = encodeImageBytes(bytes)
        const imageDataUrl = `data:image/${payload.mainWorkflow.imageFormat};base64,${encodedImage}`
        const digest = await hashQueueResourceBytes(bytes)
        const transactionId = `queue-${sha256Utf8(job.id).slice(0, 48)}`
        const artifactReference: QueueArtifactReference = {
            kind: 'output-writer',
            artifactId: `artifact:${job.id}`,
            digest,
            mimeType: `image/${payload.mainWorkflow.imageFormat}`,
        }
        await context.bindOutput(transactionId, artifactReference)
        let historyCommitted = false
        const historyId = `queue-history:${job.id}`
        let sequenceConflict = false
        let artifactRegistration: QueueArtifactRegistration | null = null
        const currentR2 = payload.mainWorkflow.r2Delivery.planned
        const preserveProviderOriginal = payload.mainWorkflow.metadataMode === 'strip-and-sidecar'
            || currentR2?.profile.publicMode === 'private'
        const rightsEffectiveDate = payload.mainWorkflow.output.rightsXmpEnabled === true
            && isRightsEffectiveDate(payload.mainWorkflow.output.rightsEffectiveDate)
            ? payload.mainWorkflow.output.rightsEffectiveDate
            : null
        const rightsOwner = isRightsOwner(payload.mainWorkflow.output.rightsOwner)
            ? payload.mainWorkflow.output.rightsOwner
            : DEFAULT_RIGHTS_OWNER
        const output = await getRuntimeOutputWriter().write({
            transactionId,
            sourceJobId: job.id,
            ...(outputReservation === null ? {} : { outputReservation }),
            includeFinalImageFacts: true,
            destination: {
                ...(payload.mainWorkflow.output.portableDirectory === undefined
                    ? {}
                    : { portableDirectory: payload.mainWorkflow.output.portableDirectory }),
                directory: payload.mainWorkflow.output.directory,
                useAbsolutePath: payload.mainWorkflow.output.useAbsolutePath,
                capabilityFallbackDirectory: payload.mainWorkflow.output.capabilityFallbackDirectory,
                workflowDefaultDirectory: 'NAI_Blue_Output',
                fileName: payload.mainWorkflow.output.fileName,
                extension: payload.mainWorkflow.imageFormat,
                collisionPolicy: payload.mainWorkflow.output.collisionPolicy,
            },
            imageBytes: bytes,
            imageDataUrl,
            preserveProviderOriginal,
            terminalWorkflowCommit: true,
            metadata: {
                params: { ...params, sentPayloadSummary, sourceJobId: job.id },
                imageFormat: payload.mainWorkflow.imageFormat,
                metadataMode: payload.mainWorkflow.metadataMode,
                includeWebpCompatibilitySidecar: true,
                ...(rightsEffectiveDate === null
                    ? {}
                    : {
                        rightsXmp: {
                            owner: rightsOwner,
                            effectiveDate: rightsEffectiveDate,
                            metadataDate: new Date().toISOString(),
                        },
                    }),
            },
            generateThumbnail: createThumbnail,
            canCommit: context.canCommit,
            commitWorkflow: async outputResult => {
                if (!context.canCommit()) throw new Error('Durable Main job was cancelled before publication')
                if (!sequenceLease.commit()) {
                    sequenceConflict = true
                    throw new Error('Fragment sequence changed before durable Main output commit')
                }
                artifactRegistration = await registerQueueArtifact(
                    job,
                    artifactReference,
                    outputResult,
                    undefined,
                    currentR2?.profile.publicMode === 'private',
                )
                presentation.commitHistory({
                    id: historyId,
                    url: outputResult.thumbnailDataUrl ?? imageDataUrl,
                    prompt: payload.mainWorkflow.finalPrompt,
                    seed: params.seed,
                    timestamp: new Date(),
                    sentPayloadSummary,
                    ...(artifactRegistration === null
                        ? {}
                        : {
                            artifactId: artifactRegistration.record.artifactId,
                            sourceJobId: job.id,
                            ...(job.sceneId === null ? {} : { sourceSceneId: job.sceneId }),
                        }),
                }, imageDataUrl)
                historyCommitted = true
                presentation.publishArtifact({
                    path: outputResult.path,
                    ...(artifactRegistration === null
                        ? {}
                        : {
                            artifactId: artifactRegistration.record.artifactId,
                            sourceJobId: job.id,
                            ...(job.sceneId === null ? {} : { sourceSceneId: job.sceneId }),
                        }),
                })
                await context.commitOutput(transactionId, artifactReference)
            },
            rollbackWorkflow: async () => {
                if (historyCommitted) {
                    presentation.rollbackHistory(historyId, imageDataUrl)
                    historyCommitted = false
                }
                await rollbackQueueArtifactRegistration(artifactRegistration)
                artifactRegistration = null
            },
        }).catch(async error => {
            if (sequenceConflict) {
                if (job.snapshot.providerExecutionEnvelope !== undefined && context.canCommit()) {
                    const diagnosticEventId = reportDiagnostic(error, {
                        operation: 'queue.main.write-spooled', stage: 'sequence-commit', jobId: job.id,
                    }).eventId
                    await context.requeueSpooledResult({ diagnosticEventId, pauseReason: 'fatal' })
                }
                throw new QueueExecutionError('fatal', 'Fragment sequence changed before Main commit')
            }
            if (outputReservation !== null && isReservedOutputCollision(error)) {
                await markReservedQueueOutputConflict(job, context)
                throw new QueueExecutionError('fatal', 'Reserved Main output collided before commit')
            }
            if (job.snapshot.providerExecutionEnvelope !== undefined && context.canCommit()) {
                const diagnosticEventId = reportDiagnostic(error, {
                    operation: 'queue.main.write-spooled', stage: 'output-writer', jobId: job.id,
                }).eventId
                await context.requeueSpooledResult({ diagnosticEventId, pauseReason: 'local-io' })
            }
            throw error
        })
        if (output.status === 'cancelled') return
        const registeredArtifact = artifactRegistration as unknown as QueueArtifactRegistration | null
        await ingestCommittedMainOutput(output.result, {
            jobId: job.id,
            artifactId: registeredArtifact?.record.artifactId ?? artifactReference.artifactId,
            folderId: payload.mainWorkflow.output.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
            imageFormat: payload.mainWorkflow.imageFormat,
            prompt: payload.mainWorkflow.finalPrompt,
            params,
            fallbackByteSize: bytes.byteLength,
            base64Body: encodedImage,
        })
        if (currentR2 !== null && registeredArtifact !== null) {
            try {
                let sidecar: Parameters<typeof enqueueR2Release>[0]['sidecar']
                if (currentR2.profile.publicMode === 'private') {
                    if (!output.result.sidecarFile || registeredArtifact.record.sidecar === null) {
                        throw new Error('Private R2 release output is missing committed sidecar authority')
                    }
                    sidecar = {
                        file: registeredArtifact.record.sidecar.file,
                        localPath: output.result.sidecarFile.displayPath,
                        digest: registeredArtifact.record.sidecar.digest as `sha256:${string}`,
                        size: registeredArtifact.record.sidecar.size!,
                    }
                }
                await enqueueR2Release({
                    snapshot: currentR2,
                    readiness: 'ready',
                    artifact: registeredArtifact.record,
                    originalLocalPath: output.result.file.displayPath,
                    ...(sidecar === undefined ? {} : { sidecar }),
                }, getRuntimeMainQueueDependencies().r2Release)
            } catch (error) {
                reportDiagnostic(error, {
                    operation: 'r2.durable-enqueue', stage: 'enqueue', jobId: job.id,
                })
            }
        } else if (preserveProviderOriginal) {
            let releaseVerified = payload.mainWorkflow.output.autoR2UploadProfileId == null
            if (payload.mainWorkflow.output.autoR2UploadProfileId != null) {
                try {
                    const release = await legacyR2Release({
                        profileId: payload.mainWorkflow.output.autoR2UploadProfileId,
                        sourceJobId: job.id,
                        imageFormat: payload.mainWorkflow.imageFormat,
                        output: output.result,
                        bucket: payload.mainWorkflow.output.r2Bucket,
                        prefix: payload.mainWorkflow.output.r2Prefix,
                    })
                    releaseVerified = release.status === 'uploaded'
                    if (!releaseVerified && release.status !== 'queued') {
                        reportDiagnostic(new Error(`Generated R2 release did not complete: ${release.status}`), {
                            operation: 'r2.generated-release',
                            stage: release.status,
                            jobId: job.id,
                        })
                    }
                } catch (error) {
                    reportDiagnostic(error, {
                        operation: 'r2.generated-release',
                        stage: 'upload',
                        jobId: job.id,
                    })
                }
            }
            if (payload.mainWorkflow.output.deleteOriginalAfterRelease === true && releaseVerified) {
                try {
                    await legacyR2Cleanup(output.result)
                } catch (error) {
                    reportDiagnostic(error, {
                        operation: 'output.provider-original',
                        stage: 'discard-after-release',
                        jobId: job.id,
                    })
                }
            }
        }
        if (encodedVibes && encodedVibes.length > 0) {
            presentation.updateEncodedVibes(encodedVibes)
        }
        if (context.executionMode === 'provider') {
            const slot = context.tokenSlotId === 'slot-2' ? 2 : 1
            presentation.refreshAnlas(slot)
        }
    } finally {
        sequenceLease.release()
        presentation.finishExecution()
    }
}
