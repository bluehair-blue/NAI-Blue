import type { SceneResultPresentationPort } from '@/application/scene/scene-result-presentation-port'
import { linkSceneArtifact } from '@/application/scene/link-scene-artifact'
import type { GenerationJob } from '@/domain/queue/types'
import { reserveSceneFragmentSequenceProposal } from '@/lib/scene-generation/fragment-runtime'
import { saveSceneResult } from '@/lib/scene-generation/save-scene-result'
import { executeNovelAIImageTransport } from '@/services/generation/novelai-image-transport'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import {
    isSupportedNaiPayloadBuilderRevision,
    queryNaiGenerationCompatibility,
} from '@/services/nai/compatibility'
import type { QueueExecutorContext } from './durable-queue-coordinator'
import { QueueExecutionError } from './durable-queue-coordinator'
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
import { decodeSceneJobSnapshot } from './scene-job-snapshot-codec'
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
    requireTransportImage,
    reusableSpooledResult,
    runLegacyR2Release,
} from './queue-executor-shared'
import { getRuntimeMainQueueDependencies } from './main-queue-runtime-dependencies'
import { getRuntimeSceneRepository } from '@/lib/scene-migration-startup'
import { applySceneDocumentProjection } from '@/lib/scene-authority-runtime'
import {
    markReservedQueueOutputConflict,
    preflightReservedQueueOutput,
} from './output-reservation-preflight'
import type { OutputWriterDestination, OutputWriteResult } from '@/services/output/output-writer'
import { assertRequiredR2DispatchReady } from './required-r2-dispatch-readiness'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import { SINGLE_IMAGE_SCENE_ID } from '@/domain/image-output/output-naming'
import { retireReplacedImage } from '@/services/output/replace-existing-image'

function reservedSceneDestination(
    payload: ReturnType<typeof decodeSceneJobSnapshot>,
    imageFormat: 'png' | 'webp',
): OutputWriterDestination {
    const outputContext = payload.sceneWorkflow.outputContext
    return {
        directory: outputContext.directory ?? payload.sceneWorkflow.saveContext.sceneSavePath,
        useAbsolutePath: outputContext.useAbsoluteScenePath,
        capabilityFallbackDirectory: outputContext.capabilityFallbackDirectory,
        workflowDefaultDirectory: 'NAI_Blue_Scene',
        fileName: outputContext.fileName,
        extension: imageFormat,
        collisionPolicy: 'error',
    }
}

/**
 * Depends on the immutable Scene snapshot, Queue lease context, shared NAI
 * transport, output transaction, and injected result Presentation port. It owns
 * replayable job execution while target selection, composition planning, and
 * enqueue remain in scene-queue-adapter.
 */
export async function executeSceneQueueJob(
    job: GenerationJob,
    context: QueueExecutorContext,
    dependencies: { readonly presentation: SceneResultPresentationPort },
): Promise<void> {
    const { legacyR2Release } = getRuntimeMainQueueDependencies()
    const payload = decodeSceneJobSnapshot(job.snapshot)
    const params = await hydrateGenerationParams(payload, job.snapshot.resources, getRuntimeQueueResourceMaterializer())
    params.sourceJobId = job.id
    const imageFormat = payload.sceneWorkflow.mimeType === 'image/webp' ? 'webp' : 'png'
    const streaming = payload.queueExecution.streaming && !payload.queueExecution.sourceEdit
    const envelope = job.snapshot.providerExecutionEnvelope
    if (envelope !== undefined) {
        if (!isSupportedNaiPayloadBuilderRevision(payload.payloadBuilderRevision)) {
            throw new QueueExecutionError(
                'compatibility',
                `Unsupported Scene payload builder revision: ${payload.payloadBuilderRevision}`,
            )
        }
        const compatibility = queryNaiGenerationCompatibility(
            params,
            payload.payloadBuilderRevision,
            streaming,
        )
        assertExecutableCompatibility(compatibility)
        await assertQueueProviderEnvelope('Scene', job, context, { params, imageFormat, streaming, compatibility })
    }
    const reservedSnapshot = job.snapshot.outputReservation
    if (payload.sceneWorkflow.batch !== undefined && reservedSnapshot === undefined) {
        throw new QueueExecutionError('fatal', 'Scene batch is missing its output reservation')
    }
    if (reservedSnapshot !== undefined
        && payload.sceneWorkflow.outputContext.fileName !== reservedSnapshot.relativePath) {
        await markReservedQueueOutputConflict(job, context)
        throw new QueueExecutionError('fatal', 'Scene snapshot filename does not match its reservation')
    }
    if (reservedSnapshot !== undefined && context.executionMode === 'provider') {
        assertQueueCostConsent(context, params, payload.sceneWorkflow.costConsent)
    }
    const outputReservation = await preflightReservedQueueOutput(
        job,
        context,
        reservedSceneDestination(payload, imageFormat),
        { replaceExisting: payload.sceneWorkflow.outputContext.replaceExisting },
    )
    const sequenceLease = payload.sceneWorkflow.sequenceCommitProposal === null
        ? null
        : reserveSceneFragmentSequenceProposal(payload.sceneWorkflow.sequenceCommitProposal)
    if (payload.sceneWorkflow.sequenceCommitProposal !== null && sequenceLease === null) {
        throw new QueueExecutionError('transient', 'Fragment sequence changed before durable reservation')
    }
    try {
        await context.updateProgress('transport', 0, Math.max(1, params.steps))
        const progress = createQueueStreamProgress(context, params.steps)
        let imageData: string
        let bytes: Uint8Array
        let sentPayloadSummary: string | undefined
        let encodedVibes: string[] | undefined
        if (envelope !== undefined) {
            const { providerResultSpool, faultInjector } = getRuntimeMainQueueDependencies()
            let spooled: SpooledProviderResult | null = reusableSpooledResult('Scene', context)
            if (spooled === null) {
                await assertRequiredR2DispatchReady(payload.sceneWorkflow.r2Delivery)
                spooled = await dispatchAndSpool(
                    context,
                    params,
                    imageFormat,
                    streaming,
                    providerResultSpool,
                    faultInjector,
                    progress.onProgress,
                )
            }
            bytes = await readSpooledResultBytes('Scene', job, context, providerResultSpool, spooled.receipt)
            sentPayloadSummary = spooled.sentPayloadSummary
            encodedVibes = spooled.encodedVibes
            imageData = `data:image/${imageFormat};base64,${encodeImageBytes(bytes)}`
        } else {
            await assertRequiredR2DispatchReady(payload.sceneWorkflow.r2Delivery)
            const result = requireTransportImage('Scene', await executeNovelAIImageTransport({
                token: context.token,
                params,
                imageFormat,
                streaming,
                signal: context.signal,
                onProgress: progress.onProgress,
            }))
            if (result === null) return
            imageData = result.imageData
            bytes = decodeImageBytes(result.imageData)
            sentPayloadSummary = result.sentPayloadSummary
            encodedVibes = result.encodedVibes
        }
        await progress.flush()
        if (!context.canCommit()) return

        const digest = await hashQueueResourceBytes(bytes)
        const { transactionId, artifactReference } = queueOutputIdentity(job.id, digest, payload.sceneWorkflow.mimeType)
        await context.bindOutput(transactionId, artifactReference)
        let artifactRegistration: QueueArtifactRegistration | null = null
        const autoR2UploadProfileId = payload.sceneWorkflow.outputContext.autoR2UploadProfileId
        const currentR2 = payload.sceneWorkflow.r2Delivery.planned
        const ingestSavedToImageIndex = async (output: OutputWriteResult): Promise<void> => {
            const displayPath = output.file?.displayPath
            if (!displayPath) return
            await ingestCommittedQueueOutput(output, {
                jobId: job.id,
                artifactId: artifactRegistration?.record.artifactId ?? artifactReference.artifactId,
                folderId: payload.sceneWorkflow.outputContext.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
                sceneId: payload.sceneWorkflow.scene.id,
                filePath: displayPath,
                fileSize: bytes.byteLength,
                contentSha256: digest,
                production: payload.sceneWorkflow.production,
                imageFormat,
                prompt: payload.sceneWorkflow.finalPrompt,
                params,
                base64Body: imageData.replace(/^data:image\/[^;]+;base64,/, ''),
            })
        }
        let restoreReplaced: (() => Promise<void>) | null = null
        try {
            // The provider already delivered the image, so the old file only gives way to a real result.
            if (payload.sceneWorkflow.outputContext.replaceExisting === true) {
                restoreReplaced = await retireReplacedImage(
                    reservedSceneDestination(payload, imageFormat),
                    {
                        id: payload.sceneWorkflow.outputContext.generationFolderId ?? DEFAULT_GENERATION_FOLDER_ID,
                        depth: payload.sceneWorkflow.outputContext.directorySegments?.length ?? 0,
                    },
                )
            }
            const saved = await saveSceneResult(
                payload.sceneWorkflow.scene,
                payload.sceneWorkflow.saveContext,
                payload.sceneWorkflow.finalPrompt,
                params,
                imageData,
                payload.sceneWorkflow.mimeType,
                encodedVibes,
                {
                    presentation: dependencies.presentation,
                    canSave: context.canCommit,
                    sentPayloadSummary,
                    sourceJobId: job.id,
                    outputTransactionId: transactionId,
                    outputContext: payload.sceneWorkflow.outputContext,
                    ...(outputReservation === null ? {} : { outputReservation }),
                    afterSave: async output => {
                        await ingestSavedToImageIndex(output)
                        if (currentR2 !== null) {
                            if (artifactRegistration === null) throw new Error('R2 release requires a committed ArtifactRecord')
                            await enqueueQueueR2Release(
                                currentR2, artifactRegistration.record, output, getRuntimeMainQueueDependencies().r2Release,
                            )
                        } else if (autoR2UploadProfileId != null) {
                            await runLegacyR2Release(legacyR2Release, {
                                profileId: autoR2UploadProfileId,
                                sourceJobId: job.id,
                                imageFormat,
                                output,
                                bucket: payload.sceneWorkflow.outputContext.r2Bucket,
                                prefix: payload.sceneWorkflow.outputContext.r2Prefix,
                            })
                        }
                    },
                    ...(sequenceLease === null ? {} : { beforeFinalize: () => sequenceLease.commit() }),
                    registerArtifact: async output => {
                        artifactRegistration = await registerQueueArtifact(
                            job,
                            artifactReference,
                            output,
                            undefined,
                            currentR2?.profile.publicMode === 'private',
                        )
                        return artifactRegistration === null
                            ? null
                            : {
                                artifactId: artifactRegistration.record.artifactId,
                                sourceJobId: job.id,
                                sourceSceneId: job.sceneId,
                            }
                    },
                    linkArtifact: async lineage => {
                        if (payload.sceneWorkflow.scene.id === SINGLE_IMAGE_SCENE_ID) return
                        const linked = await linkSceneArtifact(getRuntimeSceneRepository(), {
                            presetId: payload.sceneWorkflow.saveContext.activePresetId,
                            sceneId: payload.sceneWorkflow.scene.id,
                            artifactId: lineage.artifactId,
                            createdAt: artifactRegistration?.record.createdAt ?? new Date().toISOString(),
                            favorite: false,
                        })
                        if ('document' in linked) {
                            applySceneDocumentProjection(linked.document)
                            return
                        }
                        throw new Error(`Scene artifact link remains pending: ${linked.status}`)
                    },
                    rollbackArtifact: async () => {
                        await rollbackQueueArtifactRegistration(artifactRegistration)
                        artifactRegistration = null
                    },
                    commitDurable: () => context.commitOutput(transactionId, artifactReference),
                },
            )
            if (saved) restoreReplaced = null
            if (!saved && !context.signal.aborted) {
                throw new QueueExecutionError('transient', 'Scene output was not committed')
            }
            if (context.executionMode === 'provider') {
                dependencies.presentation.refreshAnlas?.(refreshedAnlasSlot(context))
            }
        } catch (error) {
            if (outputReservation !== null && isReservedOutputCollision(error)) {
                await markReservedQueueOutputConflict(job, context)
                throw new QueueExecutionError('fatal', 'Reserved Scene output collided during final commit')
            }
            throw error
        } finally {
            // A failed restore leaves the old image in the trash; the save error stays the one that is reported.
            await restoreReplaced?.().catch((error: unknown) => {
                reportDiagnostic(error, { operation: 'queue.scene.overwrite', stage: 'restore-replaced', jobId: job.id })
            })
        }
    } finally {
        sequenceLease?.release()
    }
}
