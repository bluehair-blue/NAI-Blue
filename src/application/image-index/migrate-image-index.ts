/**
 * Idempotent Phase 4 migration consolidating the four legacy image record stores
 * (ArtifactRepository, SceneDocument.artifactRefs, Library items, recent history)
 * into the unified ImageIndexPort (ADR-022 #1) and decoupling SceneDocument.artifactRefs.
 *
 * Dependencies: domain/* and application/* ports only.
 */

import type { ArtifactRecord } from '@/domain/organizer/types'
import type { FolderMigrationMap } from '@/domain/workbench/types'
import {
    IMAGE_ANNOTATIONS_BACKUP_SCHEMA_VERSION,
    type ImageAnnotationsBackupDocument,
    type UpsertIndexRecordInput,
} from '@/domain/image-index/types'
import type { SceneDocument, SceneRepositoryPort } from '@/application/scene/scene-repository'
import type { ImageIndexPort } from './image-index-port'

export interface LegacyLibraryMigrationItem {
    readonly id: string
    readonly name: string
    readonly path: string
    readonly width: number
    readonly height: number
    readonly createdAt: number
    readonly generationFolderId?: string | null
    readonly format?: 'png' | 'webp'
    readonly sidecarPath?: string | null
    readonly isStack?: boolean
    readonly stackItems?: readonly LegacyLibraryMigrationItem[]
}

export interface LegacyHistoryMigrationItem {
    readonly id: string
    readonly path: string
    readonly timestamp: number
    readonly prompt?: string
    readonly negativePrompt?: string
    readonly seed?: number
    readonly model?: string
    readonly width?: number
    readonly height?: number
    readonly folderId?: string | null
}

export interface ImageIndexMigrationInput {
    readonly index: ImageIndexPort
    readonly scenes: SceneRepositoryPort
    readonly defaultFolderId: string
    readonly folderMigrationMap: FolderMigrationMap | null
    readonly artifacts: readonly ArtifactRecord[]
    readonly resolveArtifactPath: (record: ArtifactRecord) => Promise<string | null>
    readonly deletedSceneOverlay?: Readonly<Record<string, { readonly deleted?: boolean }>>
    /** Optional normalized directory path -> GenerationFolderV2 id map so folderId matches actual disk directory. */
    readonly folderPathToId?: Readonly<Record<string, string>>
    readonly libraryItems?: readonly LegacyLibraryMigrationItem[]
    readonly recentHistory?: readonly LegacyHistoryMigrationItem[]
    readonly stripSceneArtifactRefs?: boolean
    readonly nowIso?: string
}

export interface ImageIndexMigrationResult {
    readonly migratedCount: number
    readonly strippedSceneDocuments: number
    readonly annotationsBackup: ImageAnnotationsBackupDocument
}

function fileNameOf(filePath: string): string {
    const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
    return idx >= 0 ? filePath.slice(idx + 1) : filePath
}

function normKey(filePath: string): string {
    return filePath.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function parentDirKey(filePath: string): string {
    const n = normKey(filePath)
    const idx = n.lastIndexOf('/')
    return idx > 0 ? n.slice(0, idx) : ''
}

function inferFormat(filePath: string, fallback = 'png'): string {
    const lower = filePath.toLowerCase()
    if (lower.endsWith('.webp')) return 'webp'
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'jpeg'
    if (lower.endsWith('.png')) return 'png'
    return fallback
}

function flattenLibraryItems(items: readonly LegacyLibraryMigrationItem[]): LegacyLibraryMigrationItem[] {
    const out: LegacyLibraryMigrationItem[] = []
    for (const item of items) {
        if (item.isStack && item.stackItems) {
            out.push(...flattenLibraryItems(item.stackItems))
        } else if (item.path && !item.path.startsWith('data:') && !item.path.startsWith('memory:')) {
            out.push(item)
        }
    }
    return out
}

export async function migrateLegacyImageRecordsToIndex(
    input: ImageIndexMigrationInput,
): Promise<ImageIndexMigrationResult> {
    const nowIso = input.nowIso ?? new Date().toISOString()
    const documents: SceneDocument[] = input.scenes.listDocumentRecords !== undefined
        ? [...await input.scenes.listDocumentRecords()]
        : await (async () => {
            const summaries = await input.scenes.listDocuments()
            const list: SceneDocument[] = []
            for (const s of summaries) {
                const doc = await input.scenes.getDocument(s.presetId)
                if (doc) list.push(doc)
            }
            return list
        })()

    // Map artifactId -> linked scenes (supports many-to-many without loss) & favorite flag
    const artifactSceneLinks = new Map<string, Set<string>>()
    const artifactFavorites = new Set<string>()
    const artifactFolderHint = new Map<string, string>()
    const deletedSceneArtifactPairs = new Set<string>()
    if (input.deletedSceneOverlay) {
        for (const [overlayKey, entry] of Object.entries(input.deletedSceneOverlay)) {
            if (!entry?.deleted) continue
            const parts = overlayKey.split(':')
            if (parts.length >= 3) {
                const sceneId = parts[1]
                const artifactId = parts.slice(2).join(':')
                deletedSceneArtifactPairs.add(`${sceneId}:${artifactId}`)
            }
        }
    }

    const folderByDir = new Map<string, string>()
    if (input.folderPathToId) {
        for (const [dirPath, fid] of Object.entries(input.folderPathToId)) {
            const key = normKey(dirPath)
            if (key) folderByDir.set(key, fid)
        }
    }
    const resolveFolderByPath = (filePath: string, fallbackFolderId: string): string => {
        const parent = parentDirKey(filePath)
        return (parent ? folderByDir.get(parent) : undefined) ?? fallbackFolderId
    }

    const resolveSceneFolderId = (presetId: string, explicitFolderId?: string | null): string => {
        if (explicitFolderId) {
            return input.folderMigrationMap?.legacyGenerationFolderToFolderId[explicitFolderId]
                ?? explicitFolderId
        }
        return input.folderMigrationMap?.legacyPresetToFolderId[presetId]
            ?? input.defaultFolderId
    }

    for (const doc of documents) {
        for (const scene of doc.scenes) {
            const folderId = resolveSceneFolderId(doc.presetId, scene.generationFolderId)
            for (const ref of scene.artifactRefs) {
                const overlayKey = `${doc.presetId}:${scene.id}:${ref.artifactId}`
                if (input.deletedSceneOverlay?.[overlayKey]?.deleted) continue
                let set = artifactSceneLinks.get(ref.artifactId)
                if (!set) {
                    set = new Set()
                    artifactSceneLinks.set(ref.artifactId, set)
                }
                set.add(scene.id)
                if (ref.favorite) artifactFavorites.add(ref.artifactId)
                if (!artifactFolderHint.has(ref.artifactId)) {
                    artifactFolderHint.set(ref.artifactId, folderId)
                }
            }
        }
    }

    const byPathKey = new Map<string, UpsertIndexRecordInput>()

    const mergeRecord = (rec: UpsertIndexRecordInput): void => {
        const key = normKey(rec.filePath)
        const prev = byPathKey.get(key)
        if (!prev) {
            byPathKey.set(key, rec)
            return
        }
        const mergedScenes = [...new Set([...prev.sceneIds, ...rec.sceneIds])]
        byPathKey.set(key, {
            ...prev,
            sceneIds: mergedScenes,
            folderId: prev.folderId || rec.folderId,
            width: prev.width || rec.width,
            height: prev.height || rec.height,
            contentSha256: prev.contentSha256 ?? rec.contentSha256,
            seed: prev.seed ?? rec.seed,
            model: prev.model || rec.model,
            prompt: prev.prompt || rec.prompt,
            negativePrompt: prev.negativePrompt || rec.negativePrompt,
            favorite: prev.favorite || rec.favorite,
            sidecarPath: prev.sidecarPath ?? rec.sidecarPath,
            artifactId: prev.artifactId ?? rec.artifactId,
            sourceJobId: prev.sourceJobId ?? rec.sourceJobId,
            createdAt: Math.min(prev.createdAt, rec.createdAt),
        })
    }

    // 1. ArtifactRepository + SceneDocument.artifactRefs links
    const migratedArtifactIds = new Set<string>()
    for (const artifact of input.artifacts) {
        let resolvedPath: string | null = null
        try {
            resolvedPath = await input.resolveArtifactPath(artifact)
        } catch {
            resolvedPath = null
        }
        if (!resolvedPath) continue

        const sceneIds = new Set<string>(artifactSceneLinks.get(artifact.artifactId) ?? [])
        if (
            artifact.sourceSceneId
            && !deletedSceneArtifactPairs.has(`${artifact.sourceSceneId}:${artifact.artifactId}`)
        ) {
            sceneIds.add(artifact.sourceSceneId)
        }
        const hintFolderId = artifactFolderHint.get(artifact.artifactId) ?? input.defaultFolderId
        const folderId = resolveFolderByPath(resolvedPath, hintFolderId)
        const createdAt = Number.isFinite(Date.parse(artifact.createdAt))
            ? Date.parse(artifact.createdAt)
            : Date.now()
        const rawSha = artifact.contentChecksum.startsWith('sha256:')
            ? artifact.contentChecksum.slice(7)
            : artifact.contentChecksum

        migratedArtifactIds.add(artifact.artifactId)
        mergeRecord({
            id: `art-${artifact.artifactId}`,
            folderId,
            sceneIds: [...sceneIds],
            fileName: artifact.original.file.fileName || fileNameOf(resolvedPath),
            filePath: resolvedPath,
            fileSize: artifact.original.size,
            mtimeMs: createdAt,
            createdAt,
            width: 0,
            height: 0,
            format: artifact.original.format,
            contentSha256: rawSha.length === 64 ? rawSha : null,
            seed: null,
            model: '',
            prompt: '',
            negativePrompt: '',
            parsedParamsJson: null,
            rawFormat: null,
            source: 'app',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: artifactFavorites.has(artifact.artifactId),
            sidecarPath: null,
            artifactId: artifact.artifactId,
            sourceJobId: artifact.sourceJobId,
        })
    }

    // 2. Legacy Library items (flattened)
    for (const item of flattenLibraryItems(input.libraryItems ?? [])) {
        const hintFolderId = item.generationFolderId
            ? (input.folderMigrationMap?.legacyGenerationFolderToFolderId[item.generationFolderId] ?? item.generationFolderId)
            : input.defaultFolderId
        const folderId = resolveFolderByPath(item.path, hintFolderId)
        mergeRecord({
            id: `lib-${item.id}`,
            folderId,
            sceneIds: [],
            fileName: fileNameOf(item.path),
            filePath: item.path,
            fileSize: 0,
            mtimeMs: item.createdAt,
            createdAt: item.createdAt,
            width: item.width,
            height: item.height,
            format: item.format ?? inferFormat(item.path),
            contentSha256: null,
            seed: null,
            model: '',
            prompt: '',
            negativePrompt: '',
            parsedParamsJson: null,
            rawFormat: null,
            source: 'external',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: false,
            sidecarPath: item.sidecarPath ?? null,
            artifactId: null,
            sourceJobId: null,
        })
    }

    // 3. Recent history items
    for (const hist of input.recentHistory ?? []) {
        if (!hist.path || hist.path.startsWith('data:') || hist.path.startsWith('memory:')) continue
        const folderId = resolveFolderByPath(hist.path, hist.folderId ?? input.defaultFolderId)
        mergeRecord({
            id: `hist-${hist.id}`,
            folderId,
            sceneIds: [],
            fileName: fileNameOf(hist.path),
            filePath: hist.path,
            fileSize: 0,
            mtimeMs: hist.timestamp,
            createdAt: hist.timestamp,
            width: hist.width ?? 0,
            height: hist.height ?? 0,
            format: inferFormat(hist.path),
            contentSha256: null,
            seed: hist.seed ?? null,
            model: hist.model ?? '',
            prompt: hist.prompt ?? '',
            negativePrompt: hist.negativePrompt ?? '',
            parsedParamsJson: null,
            rawFormat: null,
            source: 'app',
            productionRunId: null,
            productionJobKey: null,
            excluded: false,
            seen: true,
            favorite: false,
            sidecarPath: null,
            artifactId: null,
            sourceJobId: null,
        })
    }

    const records = [...byPathKey.values()]
    let migratedCount = 0
    for (let start = 0; start < records.length; start += 250) {
        migratedCount += await input.index.upsertRecords(records.slice(start, start + 250))
    }

    // 4. Decouple ONLY artifactRefs that were committed to SQLite or explicitly tombstoned in deletedSceneOverlay.
    // Unresolved/unmigrated refs stay intact so scene links & favorites are never lost.
    let strippedSceneDocuments = 0
    if (input.stripSceneArtifactRefs !== false && (migratedArtifactIds.size > 0 || deletedSceneArtifactPairs.size > 0)) {
        for (const doc of documents) {
            const shouldStrip = (sceneId: string, artifactId: string): boolean =>
                migratedArtifactIds.has(artifactId)
                || deletedSceneArtifactPairs.has(`${sceneId}:${artifactId}`)
            const hasStrippableRef = doc.scenes.some(scene =>
                scene.artifactRefs.some(ref => shouldStrip(scene.id, ref.artifactId)),
            )
            if (!hasStrippableRef) continue
            const stripped: SceneDocument = {
                ...doc,
                revision: doc.revision + 1,
                updatedAt: nowIso,
                scenes: doc.scenes.map(scene => {
                    const remaining = scene.artifactRefs.filter(ref => !shouldStrip(scene.id, ref.artifactId))
                    return remaining.length === scene.artifactRefs.length
                        ? scene
                        : { ...scene, artifactRefs: remaining }
                }),
            }
            const res = await input.scenes.commit(stripped, doc.revision)
            if (res.status === 'COMMITTED') {
                strippedSceneDocuments += 1
            }
        }
    }

    const rows = await input.index.exportAnnotations()
    return {
        migratedCount,
        strippedSceneDocuments,
        annotationsBackup: {
            schemaVersion: IMAGE_ANNOTATIONS_BACKUP_SCHEMA_VERSION,
            rows,
            updatedAt: nowIso,
        },
    }
}
