import type { GenerationJob } from '@/domain/queue/types'
import { reserveWildcardSequenceProposal } from '@/lib/fragment-processor'
import { createThumbnail } from '@/lib/image-utils'
import { executeNovelAIImageTransport } from '@/services/generation/novelai-image-transport'
import {
    isSupportedNaiPayloadBuilderRevision,
    queryNaiGenerationCompatibility,
} from '@/services/nai/compatibility'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { getRuntimeOutputWriter } from '@/services/output/output-writer'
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
import {
    DEFAULT_RIGHTS_OWNER,
    isRightsEffectiveDate,
    isRightsOwner,
} from '@/domain/workflow/bluehair-rights-policy'
import {
    dispatchAndSpool,
    type SpooledProviderResult,
} from './provider-safe-image-dispatch'
import {
    assertExecutableCompatibility,
    assertQueueCostConsent,
    assertQueueProviderEnvelope,
    createQueueStreamProgress,
    decodeImageBytes,
    encodeImageBytes,
    enqueueQueueR2Release,
    ingestCommittedQueueOutput,
    isReservedOutputCollision,
    queueOutputIdentity,
    readSpooledResultBytes,
    refreshedAnlasSlot,
    requeueSpooledResult,
    requireTransportImage,
    reusableSpooledResult,
    runLegacyR2Release,
} from './queue-executor-shared'
import {
    markReservedQueueOutputConflict,
    preflightReservedQueueOutput,
} from './output-reservation-preflight'
import { assertRequiredR2DispatchReady } from './required-r2-dispatch-readiness'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'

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
    assertExecutableCompatibility(compatibility)
    await assertQueueProviderEnvelope('Main', job, context, {
        params, imageFormat: payload.mainWorkflow.imageFormat, streaming, compatibility,
    })
    if (job.snapshot.outputReservation !== undefined && context.executionMode === 'provider') {
        assertQueueCostConsent(context, params, payload.mainWorkflow.costConsent)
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
            await requeueSpooledResult('Main', context, job.id, new Error('Fragment sequence snapshot is stale'), 'sequence-reserve', 'fatal')
        }
        throw new QueueExecutionError('fatal', 'Fragment sequence snapshot is stale before Main transport')
    }
    presentation.beginExecution()
    try {
        await context.updateProgress('transport', 0, Math.max(1, params.steps))
        const progress = createQueueStreamProgress(context, params.steps, (percent, previewImage) => {
            presentation.reportStreamProgress(percent, previewImage)
        })
        let bytes: Uint8Array
        let sentPayloadSummary: string | undefined
        let encodedVibes: string[] | undefined
        if (job.snapshot.providerExecutionEnvelope !== undefined) {
            let spooled: SpooledProviderResult | null = reusableSpooledResult('Main', context)
            if (spooled === null) {
                await assertRequiredR2DispatchReady(payload.mainWorkflow.r2Delivery)
                spooled = await dispatchAndSpool(
                    context,
                    params,
                    payload.mainWorkflow.imageFormat,
                    streaming,
                    providerResultSpool,
                    faultInjector,
                    progress.onProgress,
                )
            }
            bytes = await readSpooledResultBytes('Main', job, context, providerResultSpool, spooled.receipt)
            sentPayloadSummary = spooled.sentPayloadSummary
            encodedVibes = spooled.encodedVibes
        } else {
            await assertRequiredR2DispatchReady(payload.mainWorkflow.r2Delivery)
            const result = requireTransportImage('Main', await executeNovelAIImageTransport({
                token: context.token,
                params,
                imageFormat: payload.mainWorkflow.imageFormat,
                streaming,
                signal: context.signal,
                onProgress: progress.onProgress,
                faultInjector,
            }))
            if (result === null) return
            bytes = decodeImageBytes(result.imageData)
            sentPayloadSummary = result.sentPayloadSummary
            encodedVibes = result.encodedVibes
        }
        await progress.flush()
        if (!context.canCommit()) return

        const encodedImage = encodeImageBytes(bytes)
        const imageDataUrl = `data:image/${payload.mainWorkflow.imageFormat};base64,${encodedImage}`
        const digest = await hashQueueResourceBytes(bytes)
        const { transactionId, artifactReference } = queueOutputIdentity(
            job.id, digest, `image/${payload.mainWorkflow.imageFormat}`,
        )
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
                    await requeueSpooledResult('Main', context, job.id, error, 'sequence-commit', 'fatal')
                }
                throw new QueueExecutionError('fatal', 'Fragment sequence changed before Main commit')
            }
            if (outputReservation !== null && isReservedOutputCollision(error)) {
                await markReservedQueueOutputConflict(job, context)
                throw new QueueExecutionError('fatal', 'Reserved Main output collided before commit')
            }
            if (job.snapshot.providerExecutionEnvelope !== undefined && context.canCommit()) {
                await requeueSpooledResult('Main', context, job.id, error, 'output-writer', 'local-io')
            }
            throw error
        })
        if (output.status === 'cancelled') return
        const registeredArtifact = artifactRegistration as unknown as QueueArtifactRegistration | null
        await ingestCommittedQueueOutput(output.result, {
            jobId: job.id,
            artifactId: registeredArtifact?.record.artifactId ?? artifactReference.artifactId,
            folderId: payload.mainWorkflow.output.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
            sceneId: null,
            filePath: output.result.path,
            fileSize: output.result.finalImage?.byteSize ?? bytes.byteLength,
            contentSha256: null,
            production: undefined,
            imageFormat: payload.mainWorkflow.imageFormat,
            prompt: payload.mainWorkflow.finalPrompt,
            params,
            base64Body: encodedImage,
        })
        if (currentR2 !== null && registeredArtifact !== null) {
            try {
                await enqueueQueueR2Release(
                    currentR2, registeredArtifact.record, output.result, getRuntimeMainQueueDependencies().r2Release,
                )
            } catch (error) {
                reportDiagnostic(error, {
                    operation: 'r2.durable-enqueue', stage: 'enqueue', jobId: job.id,
                })
            }
        } else if (preserveProviderOriginal) {
            let releaseVerified = payload.mainWorkflow.output.autoR2UploadProfileId == null
            if (payload.mainWorkflow.output.autoR2UploadProfileId != null) {
                releaseVerified = await runLegacyR2Release(legacyR2Release, {
                    profileId: payload.mainWorkflow.output.autoR2UploadProfileId,
                    sourceJobId: job.id,
                    imageFormat: payload.mainWorkflow.imageFormat,
                    output: output.result,
                    bucket: payload.mainWorkflow.output.r2Bucket,
                    prefix: payload.mainWorkflow.output.r2Prefix,
                })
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
            presentation.refreshAnlas(refreshedAnlasSlot(context))
        }
    } finally {
        sequenceLease.release()
        presentation.finishExecution()
    }
}
