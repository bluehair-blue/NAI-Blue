import type {
    AgentUpscaleExecutionHooks,
    AgentUpscaleExecutionOutcome,
    AgentUpscaleGrant,
    AgentUpscaleInput,
    AgentUpscalePorts,
    AgentUpscaleRefusal,
    AgentUpscaleResult,
    AgentUpscaleStage,
    AgentUpscaleTarget,
} from '@/application/agent/agent-upscale-contract'
import type { Sha256Digest } from '@/application/generation/generation-plan-contract'
import { hashCanonicalValue } from '@/domain/composition/canonical-serialize'
import type { JsonObject, StandardPortablePathRef } from '@/domain/composition/types'
import { DEFAULT_GENERATION_FOLDER_ID } from '@/domain/generation-folders'
import type { ArtifactRecord, CreateArtifactRecordInput } from '@/domain/organizer/types'
import { createAnlasCostConsentSnapshot, type AnlasPricingBasis } from '@/domain/queue/anlas-cost-consent'
import { calculateUpscaleAnlasCost, MAX_BILLABLE_PIXEL_LIMIT } from '@/lib/anlas-calculator'
import { sha256Bytes } from '@/lib/binary-digest'
import { IS_QA_BUILD } from '@/platform/qa-runtime'
import {
    imageDataUrl,
    MAX_AGENT_IMAGE_PIXELS,
    MAX_AGENT_ORIGINAL_IMAGE_BYTES,
    readSavedArtifactImage,
    type SavedImageDependencies,
} from '@/services/agent/saved-artifact-image'
import { reportDiagnostic } from '@/services/diagnostics/error-registry'
import { getRuntimeImageIndex } from '@/services/image-index/runtime'
import { getNaiRequestGate } from '@/services/nai/request-gate'
import { getRuntimeArtifactRepository } from '@/services/organizer/runtime'
import { childOutputRef, type OutputPlatformAdapter } from '@/services/output/platform-adapter'
import { smartTools, SmartToolHttpError, type SmartToolBillingOptions } from '@/services/smart-tools'
import { normalizeImageToPng } from '@/services/smart-tools-canvas'
import { selectActiveCredentialsAreOpus, useAuthStore } from '@/stores/auth-store'

/** Dedicated output folder for agent-requested upscales (AppData in QA builds), never a caller path. */
export const AGENT_UPSCALE_DIRECTORY: Readonly<StandardPortablePathRef> = Object.freeze({
    kind: 'standard',
    root: IS_QA_BUILD ? 'app-data' : 'pictures',
    segments: ['NAI_Blue_Upscale'],
})

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
// 408 (Request Timeout) and 5xx leave provider billing uncertain and stay unknown; only clear pre-execution rejections are rejected.
const DETERMINISTIC_CLIENT_REFUSALS = new Set([400, 401, 402, 403, 409, 413, 422, 429])

export interface AgentArtifactUpscalePortOptions {
    readonly artifacts?: { get(id: string): Promise<ArtifactRecord | null>; putOriginal(input: CreateArtifactRecordInput): Promise<ArtifactRecord> }
    readonly platform?: Pick<OutputPlatformAdapter, 'resolveDirectory' | 'ensureDirectory' | 'exists' | 'readFile' | 'writeFile' | 'commitSiblingIfAbsent' | 'remove'>
    readonly readSource?: (artifactId: string, expectedChecksum: string) => Promise<{ bytes: Uint8Array; mimeType: 'image/png' | 'image/webp'; checksum: string }>
    readonly decode?: (bytes: Uint8Array, mimeType: string) => Promise<{ width: number; height: number }>
    readonly normalizePng?: (dataUrl: string) => Promise<{ dataUrl: string; width: number; height: number }>
    readonly upscale?: (dataUrl: string, token: string, billing?: SmartToolBillingOptions) => Promise<string>
    readonly getToken?: () => { token: string; activeCredentialsAreOpus: boolean } | null
    readonly isGateBusy?: () => boolean
    readonly onBalanceRefresh?: () => void | Promise<void>
    readonly ingestIndex?: (input: {
        artifactId: string
        contentSha256: string
        fileName: string
        filePath: string
        fileSize: number
        width: number
        height: number
        base64: string
    }) => Promise<void>
}

function isPng(bytes: Uint8Array): boolean {
    return bytes.length >= 8 && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)
}

function decodeBase64Png(dataUrl: string): Uint8Array {
    const prefix = 'data:image/png;base64,'
    const raw = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl
    const binary = atob(raw)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
}

async function decodeWithBrowser(bytes: Uint8Array, mimeType: string): Promise<{ width: number; height: number }> {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mimeType }))
    try { return { width: bitmap.width, height: bitmap.height } } finally { bitmap.close() }
}

const tempFileName = (requestId: string) => `.upscale-${requestId}.tmp`
const finalFileName = (checksum: Sha256Digest) => `upscale-${checksum.slice('sha256:'.length, 'sha256:'.length + 16)}.png`
const upscaleArtifactId = (checksum: Sha256Digest) => `artifact:upscale-${checksum.slice('sha256:'.length, 'sha256:'.length + 32)}`
const publicDirectory = () => ({ root: AGENT_UPSCALE_DIRECTORY.root, segments: [...AGENT_UPSCALE_DIRECTORY.segments] })

function targetHash(input: { artifactId: string; contentChecksum: Sha256Digest; width: number; height: number; estimatedAnlas: number; maxAnlas: number }): Sha256Digest {
    return `sha256:${hashCanonicalValue(input)}`
}

/** Shares the real human upscale pipeline (PNG normalization, request gate, Anlas cost consent, non-overwriting storage). */
export function createAgentArtifactUpscalePort(options: AgentArtifactUpscalePortOptions = {}): AgentUpscalePorts {
    const getArtifacts = () => options.artifacts ?? getRuntimeArtifactRepository()
    const getPlatform = async () => options.platform ?? (await import('@/services/output/tauri-output-adapter')).createRuntimeOutputPlatformAdapter()
    const decode = options.decode ?? decodeWithBrowser
    const normalizePng = options.normalizePng ?? (dataUrl => normalizeImageToPng(dataUrl))
    const runUpscale = options.upscale ?? ((dataUrl, token, billing) => smartTools.upscale(dataUrl, token, billing))
    const readSource = options.readSource ?? (async (artifactId: string, expectedChecksum: string) => {
        const deps: SavedImageDependencies | undefined = options.artifacts || options.platform
            ? { artifacts: getArtifacts(), platform: await getPlatform() } : undefined
        return readSavedArtifactImage(artifactId, expectedChecksum, deps)
    })
    const getToken = options.getToken ?? (() => {
        const auth = useAuthStore.getState()
        const token = auth.getActiveTokens()[0]?.token ?? ''
        return token ? { token, activeCredentialsAreOpus: selectActiveCredentialsAreOpus(auth) } : null
    })
    const isGateBusy = options.isGateBusy ?? (() => {
        const snap = getNaiRequestGate().getSnapshot()
        return snap.activeRequest !== null || snap.pendingCount > 0
            || (snap.cooldownUntilMs !== null && snap.cooldownUntilMs > Date.now())
    })
    const onBalanceRefresh = options.onBalanceRefresh ?? (() => {
        const auth = useAuthStore.getState()
        if (typeof auth.refreshAllAnlas === 'function') void auth.refreshAllAnlas()
    })
    const ingestIndex = options.ingestIndex ?? (async ({ artifactId, contentSha256, fileName, filePath, fileSize, width, height, base64 }) => {
        const now = Date.now()
        await getRuntimeImageIndex().ingestGeneratedImage({
            id: `agent-upscale-${now}-${Math.random().toString(36).slice(2, 8)}`,
            folderId: DEFAULT_GENERATION_FOLDER_ID,
            sceneIds: [],
            fileName,
            filePath,
            fileSize,
            mtimeMs: now,
            createdAt: now,
            width,
            height,
            format: 'png',
            contentSha256,
            seed: null,
            model: 'smart-tool:upscale',
            prompt: '',
            negativePrompt: '',
            parsedParamsJson: JSON.stringify({ toolId: 'upscale', source: 'agent-mcp' }),
            rawFormat: 'raw',
            source: 'smart-tools',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: false,
            sidecarPath: null,
            artifactId,
            sourceJobId: null,
        }, base64)
    })

    async function resolveDir() {
        const platform = await getPlatform()
        const directory = await platform.resolveDirectory({
            portableDirectory: structuredClone(AGENT_UPSCALE_DIRECTORY) as StandardPortablePathRef,
            workflowDefaultDirectory: 'NAI_Blue_Upscale',
        })
        await platform.ensureDirectory(directory)
        return { platform, directory }
    }

    function buildResult(
        grant: AgentUpscaleGrant,
        artifactId: string,
        contentChecksum: Sha256Digest,
        fileName: string,
        width: number,
        height: number,
        byteLength: number,
    ): AgentUpscaleResult {
        return {
            status: 'upscaled',
            artifactId,
            contentChecksum,
            width,
            height,
            sourceWidth: grant.target.width,
            sourceHeight: grant.target.height,
            format: 'png',
            byteLength,
            fileName,
            directory: publicDirectory(),
            estimatedAnlas: grant.target.estimatedAnlas,
            ...(byteLength > MAX_AGENT_ORIGINAL_IMAGE_BYTES || width * height > MAX_AGENT_IMAGE_PIXELS
                ? { exceedsPreviewLimit: true as const }
                : {}),
        }
    }

    async function commitFromTemp(
        grant: AgentUpscaleGrant,
        bytes: Uint8Array,
        outChecksum: Sha256Digest,
    ): Promise<AgentUpscaleResult | null> {
        if (!isPng(bytes)) return null
        const size = await decode(bytes, 'image/png')
        if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width < 1 || size.height < 1) return null
        const { platform, directory } = await resolveDir()
        const artifacts = getArtifacts()
        const artifactId = upscaleArtifactId(outChecksum)
        const fileName = finalFileName(outChecksum)
        const tmpRef = childOutputRef(directory, tempFileName(grant.requestId))
        const targetRef = childOutputRef(directory, fileName)

        const existing = await artifacts.get(artifactId)
        if (existing !== null && existing.original.contentChecksum === outChecksum) {
            const existingRef = childOutputRef(directory, existing.original.file.fileName)
            if (await platform.exists(existingRef)) {
                const diskBytes = await platform.readFile(existingRef)
                if (await sha256Bytes(diskBytes) === outChecksum) {
                    await platform.remove(tmpRef).catch(() => undefined)
                    return buildResult(grant, artifactId, outChecksum, existing.original.file.fileName, size.width, size.height, diskBytes.length)
                }
            }
        }

        const commit = await platform.commitSiblingIfAbsent(tmpRef, targetRef)
        if (commit.status === 'destination-exists') {
            const existingBytes = await platform.readFile(targetRef)
            if (await sha256Bytes(existingBytes) !== outChecksum) return null
            await platform.remove(tmpRef).catch(() => undefined)
        }

        await artifacts.putOriginal({
            artifactId,
            sourceJobId: null,
            sourceSceneId: null,
            file: { directory: structuredClone(AGENT_UPSCALE_DIRECTORY) as StandardPortablePathRef, fileName },
            format: 'png',
            contentChecksum: outChecksum,
            size: bytes.length,
        })
        const indexPath = targetRef.displayPath || targetRef.path
        if (indexPath) {
            const base64 = imageDataUrl(bytes, 'image/png').slice('data:image/png;base64,'.length)
            await ingestIndex({
                artifactId,
                contentSha256: outChecksum.slice('sha256:'.length),
                fileName,
                filePath: indexPath,
                fileSize: bytes.length,
                width: size.width,
                height: size.height,
                base64,
            }).catch(() => undefined)
        }
        return buildResult(grant, artifactId, outChecksum, fileName, size.width, size.height, bytes.length)
    }

    return {
        async inspect(input: AgentUpscaleInput): Promise<AgentUpscaleTarget | AgentUpscaleRefusal | null> {
            if (isGateBusy()) return { refused: 'UPSCALE_PROVIDER_BUSY' }
            if (getToken() === null) return { refused: 'UPSCALE_CREDENTIALS_MISSING' }
            let image: { bytes: Uint8Array; mimeType: 'image/png' | 'image/webp'; checksum: string }
            try { image = await readSource(input.artifactId, input.contentChecksum) } catch { return { refused: 'UPSCALE_SOURCE_UNAVAILABLE' } }
            let size: { width: number; height: number }
            try { size = await decode(image.bytes, image.mimeType) } catch { return { refused: 'UPSCALE_SOURCE_UNAVAILABLE' } }
            if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) || size.width < 1 || size.height < 1) {
                return { refused: 'UPSCALE_SOURCE_UNAVAILABLE' }
            }
            if (size.width * size.height > MAX_BILLABLE_PIXEL_LIMIT) return { refused: 'UPSCALE_TOO_LARGE' }
            const estimatedAnlas = calculateUpscaleAnlasCost({ width: size.width, height: size.height })
            if (estimatedAnlas > input.maxAnlas) return { refused: 'UPSCALE_BUDGET_EXCEEDED', estimatedAnlas }
            return {
                artifactId: input.artifactId,
                contentChecksum: input.contentChecksum,
                width: size.width,
                height: size.height,
                estimatedAnlas,
                maxAnlas: input.maxAnlas,
                targetHash: targetHash({ artifactId: input.artifactId, contentChecksum: input.contentChecksum,
                    width: size.width, height: size.height, estimatedAnlas, maxAnlas: input.maxAnlas }),
            }
        },

        async execute(target: AgentUpscaleTarget, grant: AgentUpscaleGrant, hooks: AgentUpscaleExecutionHooks): Promise<AgentUpscaleExecutionOutcome> {
            if (isGateBusy()) return { kind: 'rejected', code: 'UPSCALE_PROVIDER_BUSY' }
            const credentials = getToken()
            if (credentials === null) return { kind: 'rejected', code: 'UPSCALE_CREDENTIALS_MISSING' }
            let normalized: { dataUrl: string; width: number; height: number }
            try {
                const image = await readSource(target.artifactId, target.contentChecksum)
                normalized = await normalizePng(imageDataUrl(image.bytes, image.mimeType))
            } catch {
                return { kind: 'rejected', code: 'UPSCALE_SOURCE_UNAVAILABLE' }
            }
            if (normalized.width !== target.width || normalized.height !== target.height) {
                return { kind: 'rejected', code: 'UPSCALE_TARGET_CHANGED' }
            }
            const pricingBasis: AnlasPricingBasis = credentials.activeCredentialsAreOpus ? 'all-active-opus' : 'paid'
            const costConsent = createAnlasCostConsentSnapshot({
                pricingBasis,
                estimatedAnlas: target.estimatedAnlas,
                maxAnlas: target.maxAnlas,
                estimatedAt: grant.consentedAt,
                approvedAt: grant.consentedAt,
            })
            let dispatched = false
            let resultDataUrl: string
            try {
                resultDataUrl = await runUpscale(normalized.dataUrl, credentials.token, {
                    activeCredentialsAreOpus: credentials.activeCredentialsAreOpus,
                    costConsent,
                    requireExplicitConsent: true,
                    onBalanceRefresh,
                    beforeDispatch: async () => {
                        if (!await hooks.confirmDispatch()) return false
                        await hooks.onDispatched()
                        dispatched = true
                        return true
                    },
                })
            } catch (error) {
                if (error instanceof SmartToolHttpError) {
                    if (error.notDispatched === true) {
                        return { kind: 'rejected', code: dispatched ? 'UPSCALE_NOT_DISPATCHED' : 'AGENT_AUTHORITY_CHANGED' }
                    }
                    if (error.httpStatus !== undefined && DETERMINISTIC_CLIENT_REFUSALS.has(error.httpStatus)) {
                        return { kind: 'rejected', code: 'UPSCALE_PROVIDER_REJECTED', httpStatus: error.httpStatus }
                    }
                }
                if (!dispatched) return { kind: 'rejected', code: 'UPSCALE_NOT_DISPATCHED' }
                reportDiagnostic(error, { operation: 'agent.artifact.upscale', stage: 'provider' })
                return { kind: 'unknown', code: 'AGENT_EXECUTION_UNKNOWN' }
            }

            try {
                const outBytes = decodeBase64Png(resultDataUrl)
                if (!isPng(outBytes)) return { kind: 'unknown', code: 'AGENT_EXECUTION_UNKNOWN' }
                const outChecksum = await sha256Bytes(outBytes) as Sha256Digest
                const { platform, directory } = await resolveDir()
                const tmpRef = childOutputRef(directory, tempFileName(grant.requestId))
                await platform.writeFile(tmpRef, outBytes)
                await hooks.onReceived(outChecksum)
                const committed = await commitFromTemp(grant, outBytes, outChecksum)
                if (committed === null) return { kind: 'unknown', code: 'UPSCALE_STORAGE_FAILED' }
                return { kind: 'completed', result: committed }
            } catch (error) {
                reportDiagnostic(error, { operation: 'agent.artifact.upscale', stage: 'storage' })
                return { kind: 'unknown', code: 'UPSCALE_STORAGE_FAILED' }
            }
        },

        async reconcile(
            grant: AgentUpscaleGrant,
            stage: AgentUpscaleStage,
            receivedChecksum?: Sha256Digest,
            existingResult?: JsonObject,
        ): Promise<AgentUpscaleResult | null> {
            try {
                const checksum = receivedChecksum
                    ?? (typeof existingResult?.contentChecksum === 'string' ? existingResult.contentChecksum as Sha256Digest : undefined)
                const { platform, directory } = await resolveDir()
                const artifacts = getArtifacts()
                const tmpRef = childOutputRef(directory, tempFileName(grant.requestId))
                if (checksum) {
                    const artifactId = upscaleArtifactId(checksum)
                    const existing = await artifacts.get(artifactId)
                    if (existing !== null && existing.original.contentChecksum === checksum) {
                        const existingRef = childOutputRef(directory, existing.original.file.fileName)
                        if (await platform.exists(existingRef)) {
                            const diskBytes = await platform.readFile(existingRef)
                            if (await sha256Bytes(diskBytes) === checksum) {
                                const size = await decode(diskBytes, 'image/png')
                                await platform.remove(tmpRef).catch(() => undefined)
                                return buildResult(grant, artifactId, checksum, existing.original.file.fileName, size.width, size.height, diskBytes.length)
                            }
                        }
                    }
                    // Final file may already exist on disk if the process crashed or putOriginal failed after rename.
                    const fileName = finalFileName(checksum)
                    const targetRef = childOutputRef(directory, fileName)
                    if (await platform.exists(targetRef)) {
                        const diskBytes = await platform.readFile(targetRef)
                        if (isPng(diskBytes) && await sha256Bytes(diskBytes) === checksum) {
                            const size = await decode(diskBytes, 'image/png')
                            if (Number.isSafeInteger(size.width) && Number.isSafeInteger(size.height) && size.width >= 1 && size.height >= 1) {
                                await artifacts.putOriginal({
                                    artifactId,
                                    sourceJobId: null,
                                    sourceSceneId: null,
                                    file: { directory: structuredClone(AGENT_UPSCALE_DIRECTORY) as StandardPortablePathRef, fileName },
                                    format: 'png',
                                    contentChecksum: checksum,
                                    size: diskBytes.length,
                                })
                                await platform.remove(tmpRef).catch(() => undefined)
                                const indexPath = targetRef.displayPath || targetRef.path
                                if (indexPath) {
                                    const base64 = imageDataUrl(diskBytes, 'image/png').slice('data:image/png;base64,'.length)
                                    await ingestIndex({
                                        artifactId,
                                        contentSha256: checksum.slice('sha256:'.length),
                                        fileName,
                                        filePath: indexPath,
                                        fileSize: diskBytes.length,
                                        width: size.width,
                                        height: size.height,
                                        base64,
                                    }).catch(() => undefined)
                                }
                                return buildResult(grant, artifactId, checksum, fileName, size.width, size.height, diskBytes.length)
                            }
                        }
                    }
                }
                if ((stage === 'received' || stage === 'dispatched') && await platform.exists(tmpRef)) {
                    const tmpBytes = await platform.readFile(tmpRef)
                    if (isPng(tmpBytes)) {
                        const tmpChecksum = await sha256Bytes(tmpBytes) as Sha256Digest
                        if (!checksum || tmpChecksum === checksum) {
                            return await commitFromTemp(grant, tmpBytes, tmpChecksum)
                        }
                    }
                }
                return null
            } catch {
                return null
            }
        },
    }
}
