/**
 * 1.5.1 → Workbench Data Model Startup Migration with durable snapshot,
 * write-ahead disk journal, single-transaction commit, and crash recovery (ADR-021).
 *
 * Dependencies: domain/* and application/* only (zero lib/stores/services/Tauri imports).
 * Interacts with: lib/workbench-migration-startup.ts, tests/migration/workbench-legacy-migration.test.ts.
 * Why: migrates legacy virtual folders, presets, prompt-library, characters, and scenes
 * into real disk folders and workbench documents while keeping SceneDocument.presetId,
 * revisions, MCP sourceHash, and 1.5.1 prompt/UC output 100% intact.
 */

import {
    DEFAULT_GENERATION_FOLDER_ID,
    DEFAULT_GENERATION_FOLDER_NAME,
    isGenerationFolderDocument,
    isGenerationFolderName,
    type GenerationFolderDocument,
    type GenerationFolderV2,
} from '@/domain/generation-folders'
import {
    allocateUniqueFolderPath,
    joinDiskPath,
    normalizeDiskPath,
    resolveVirtualFolderChain,
    sanitizeDiskFolderSegment,
} from '@/domain/workbench/folder-tree'
import {
    legacyQualityToggleToPreset,
    parsePromptToFlow,
    ucPresetIndexToId,
} from '@/domain/workbench/prompt-flow'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    DEFAULT_LIBRARY_FOLDER_NAME,
    FOLDER_MIGRATION_MAP_SCHEMA_VERSION,
    LEGACY_PRESETS_FOLDER_NAME,
    LEGACY_PRESETS_SCENE_DOC_ID,
    LEGACY_PROMPT_LIBRARY_FOLDER_NAME,
    PROMPT_PRESETS_SCHEMA_VERSION,
    WORKBENCH_MIGRATION_JOURNAL_SCHEMA_VERSION,
    WORKBENCH_SCENES_SCHEMA_VERSION,
    type CharacterPositionValue,
    type FolderMigrationMap,
    type FolderMigrationMergedEntry,
    type FolderMigrationRenamedEntry,
    type MigrationDirIntent,
    type PromptFlowEntry,
    type PromptPresetCollection,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type UcFlowEntry,
    type WorkbenchMigrationJournal,
    type WorkbenchSceneCollection,
    type WorkbenchStateDocument,
} from '@/domain/workbench/types'
import type {
    SceneAuthoringRecord,
    SceneDocument,
} from '@/application/scene/scene-repository'
import { resolveGenerationFolderDiskPath } from './workbench-commands'
import type {
    WorkbenchDiskPort,
    WorkbenchKeyValueEntry,
    WorkbenchPersistencePort,
} from './workbench-repository'

export const MIGRATION_KEYS = Object.freeze({
    workbenchState: 'nai-blue-workbench-state',
    workbenchScenes: 'nai-blue-workbench-scenes',
    promptPresets: 'nai-blue-prompt-presets',
    folderMigrationMap: 'nai-blue-folder-migration-map',
    journal: 'nai-blue-workbench-migration-journal',
    snapshot: 'nai-blue-workbench-migration-snapshot',
    sceneDocuments: 'nai-blue-scene-documents',
    legacyScenes: 'nai-blue-scenes',
    scenePresentation: 'nai-blue-scene-presentation',
    folderDocuments: 'nai-blue-generation-folder-documents',
    generation: 'nai-blue-generation',
    presets: 'nai-blue-presets',
    promptLibrary: 'nai-blue-prompt-library',
    characterPrompts: 'nai-blue-character-prompts',
} as const)

const SNAPSHOT_TARGET_KEYS: readonly string[] = Object.freeze([
    MIGRATION_KEYS.workbenchState,
    MIGRATION_KEYS.workbenchScenes,
    MIGRATION_KEYS.promptPresets,
    MIGRATION_KEYS.folderMigrationMap,
    MIGRATION_KEYS.sceneDocuments,
    MIGRATION_KEYS.folderDocuments,
    MIGRATION_KEYS.characterPrompts,
    MIGRATION_KEYS.scenePresentation,
])

interface LegacyScenePresetNode {
    readonly id: string
    readonly name: string
    readonly parentId?: string | null
    readonly archivedAt?: number | string
    readonly scenes?: readonly Record<string, unknown>[]
}

interface LegacyGenerationPreset {
    readonly id: string
    readonly name: string
    readonly basePrompt?: string
    readonly additionalPrompt?: string
    readonly detailPrompt?: string
    readonly negativePrompt?: string
    readonly model?: string
    readonly steps?: number
    readonly cfgScale?: number
    readonly cfgRescale?: number
    readonly sampler?: string
    readonly scheduler?: string
    readonly variety?: boolean
    readonly qualityToggle?: boolean
    readonly ucPreset?: number
    readonly transparentBackground?: boolean
    readonly selectedResolution?: { readonly width?: number; readonly height?: number }
}

interface LegacyPromptLibraryItem {
    readonly id?: string
    readonly name?: string
    readonly title?: string
    readonly prompt?: string
    readonly text?: string
    readonly negative?: string
    readonly uc?: string
    readonly negativePrompt?: string
}

interface DurableMigrationSnapshot {
    readonly runId: string
    readonly capturedAt: string
    readonly entries: Readonly<Record<string, string | null>>
}

export interface MigrationFaultInjection {
    readonly failOnSnapshot?: boolean
    readonly failOnMkdirIndex?: number
    readonly failOnCommit?: boolean
}

export interface WorkbenchMigrationPlanSummary {
    readonly plannedDirs: readonly string[]
    readonly mergedPresets: readonly FolderMigrationMergedEntry[]
    readonly renamedFolders: readonly FolderMigrationRenamedEntry[]
    readonly sceneCount: number
    readonly legacyPresetCount: number
    readonly promptLibraryCount: number
    readonly characterCount: number
    readonly legacyPresetsFolderPath: string | null
}

export type WorkbenchMigrationResult =
    | { readonly status: 'already-committed' }
    | { readonly status: 'already-migrated' }
    | {
        readonly status: 'committed'
        readonly recoveredFromCrash: boolean
        readonly summary: WorkbenchMigrationPlanSummary
        readonly migrationMap: FolderMigrationMap
    }
    | {
        readonly status: 'rolled-back'
        readonly stage: 'snapshot' | 'mkdir' | 'commit'
        readonly error: string
    }

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson<T>(raw: string | null): T | null {
    if (!raw) return null
    try {
        return JSON.parse(raw) as T
    } catch {
        return null
    }
}

function unwrapZustandState(parsed: unknown): Record<string, unknown> | null {
    if (!isRecord(parsed)) return null
    if (isRecord(parsed.state)) return parsed.state
    return parsed
}

const DEFAULT_WORKSPACE_ID = 'local' as const

function isDefaultScenePresetId(id: string): boolean {
    return id === 'scene-default' || id === 'default'
}

interface GenerationFolderDocumentCollection {
    readonly schemaVersion: 1
    readonly documents: readonly GenerationFolderDocument[]
}

function defaultGenerationFolderDocument(workspaceId: string = DEFAULT_WORKSPACE_ID): GenerationFolderDocument {
    return {
        schemaVersion: 2,
        workspaceId,
        revision: 1,
        folders: [{
            id: DEFAULT_GENERATION_FOLDER_ID,
            displayName: DEFAULT_GENERATION_FOLDER_NAME,
            pathSegment: 'NAI_Blue_Output',
            parentId: null,
            rootDirectory: 'NAI_Blue_Output',
            useAbsolutePath: false,
            commonPrompt: '',
            autoUpload: false,
            r2ProfilePolicy: { mode: 'inherit' },
            r2BucketPolicy: { mode: 'inherit' },
            r2PrefixPolicy: { mode: 'inherit' },
        }],
    }
}

function parseFolderDocumentCollection(raw: string | null): {
    readonly otherDocs: readonly GenerationFolderDocument[]
    readonly activeDoc: GenerationFolderDocument
} {
    if (raw === null) {
        return { otherDocs: [], activeDoc: defaultGenerationFolderDocument() }
    }
    const parsed = parseJson<unknown>(raw)
    if (!isRecord(parsed)) {
        throw new Error('Corrupt nai-blue-generation-folder-documents payload; aborting workbench migration.')
    }
    if (parsed.schemaVersion === 1 && Array.isArray(parsed.documents)) {
        if (!parsed.documents.every(isGenerationFolderDocument)) {
            throw new Error('Invalid GenerationFolderDocument inside folder collection; aborting migration.')
        }
        const docs = parsed.documents as GenerationFolderDocument[]
        const active = docs.find(d => d.workspaceId === DEFAULT_WORKSPACE_ID) ?? docs[0]
        if (!active) {
            return { otherDocs: [], activeDoc: defaultGenerationFolderDocument() }
        }
        return {
            otherDocs: docs.filter(d => d.workspaceId !== active.workspaceId).map(d => structuredClone(d)),
            activeDoc: structuredClone(active),
        }
    }
    if (isGenerationFolderDocument(parsed)) {
        return { otherDocs: [], activeDoc: structuredClone(parsed) }
    }
    throw new Error('Unsupported nai-blue-generation-folder-documents schema; aborting workbench migration.')
}

function isUnmodifiedFactoryDefaultPreset(preset: LegacyGenerationPreset): boolean {
    if (preset.id !== 'default') return false
    const hasPrompt = Boolean(
        preset.basePrompt?.trim()
        || preset.additionalPrompt?.trim()
        || preset.detailPrompt?.trim()
        || preset.negativePrompt?.trim(),
    )
    if (hasPrompt) return false
    const stepsDefault = preset.steps === undefined || preset.steps === 23 || preset.steps === 28
    const cfgDefault = preset.cfgScale === undefined || preset.cfgScale === 5 || preset.cfgScale === 7
    const res = preset.selectedResolution
    const resDefault = !res || (res.width === 832 && res.height === 1216)
    return stepsDefault && cfgDefault && resDefault
}

function allocateUniqueLabel(baseName: string, usedLower: Set<string>): string {
    const clean = baseName.trim() || '이름 없음'
    if (!usedLower.has(clean.toLowerCase())) {
        usedLower.add(clean.toLowerCase())
        return clean
    }
    let idx = 2
    while (usedLower.has(`${clean} (${idx})`.toLowerCase())) idx += 1
    const next = `${clean} (${idx})`
    usedLower.add(next.toLowerCase())
    return next
}

function buildLegacySceneWorkbenchRecord(
    doc: SceneDocument,
    scene: SceneAuthoringRecord,
    nowIso: string,
): SceneWorkbenchRecord {
    // ADR-021 #11-2: 1.5.1 scenes NEVER mixed global base/UC; keep baseUnpacked/globalUcUnpacked true
    // and preserve raw text blocks intact without comma-splitting round-trips.
    // `prompts.character` / `characterNegative` belong to character captions, NOT main scene flow.
    const flow: PromptFlowEntry[] = []
    if (scene.prompts?.base && scene.prompts.base.length > 0) {
        flow.push({ kind: 'tag', text: scene.prompts.base })
    }
    const additionalText = scene.prompts?.additional !== undefined
        ? scene.prompts.additional
        : scene.scenePrompt
    if (additionalText && additionalText.length > 0) {
        flow.push({ kind: 'tag', text: additionalText })
    }

    const ucFlow: UcFlowEntry[] = []
    if (scene.prompts?.negative && scene.prompts.negative.length > 0) {
        ucFlow.push({ kind: 'tag', text: scene.prompts.negative })
    }

    const positions: Record<string, CharacterPositionValue> = {}
    const characterIds: string[] = []
    for (const caption of scene.characterCaptions ?? []) {
        characterIds.push(caption.id)
        if (scene.characterPositionEnabled) {
            positions[caption.id] = { x: caption.position.x, y: caption.position.y }
        }
    }

    const gen = scene.generation
    const own = createDefaultWorkbenchParts({
        settings: {
            ...(gen?.model ? { model: gen.model } : {}),
            ...(gen?.steps !== undefined ? { steps: gen.steps } : {}),
            ...(gen?.cfgScale !== undefined ? { guidance: gen.cfgScale } : {}),
            ...(gen?.cfgRescale !== undefined ? { rescale: gen.cfgRescale } : {}),
            ...(gen?.sampler ? { sampler: gen.sampler as typeof own.settings.sampler } : {}),
            ...(gen?.scheduler ? { noise: gen.scheduler as typeof own.settings.noise } : {}),
            ...(gen?.variety !== undefined ? { variety: gen.variety } : {}),
            ...(gen?.qualityToggle !== undefined ? { quality: legacyQualityToggleToPreset(gen.qualityToggle) } : {}),
            ...(gen?.ucPreset !== undefined ? { ucPreset: ucPresetIndexToId(gen.ucPreset) } : {}),
        },
        size: {
            width: scene.width ?? 832,
            height: scene.height ?? 1216,
        },
    })

    const promptText = flow.map(e => (e.kind === 'tag' ? e.text : '')).filter(Boolean).join(', ')
    const ucText = ucFlow.map(e => (e.kind === 'tag' ? e.text : '')).filter(Boolean).join(', ')

    return {
        sceneId: scene.id,
        presetId: doc.presetId,
        flow,
        ucFlow,
        baseUnpacked: true,
        globalUcUnpacked: true,
        ucUnpacked: [],
        prompt: promptText,
        uc: ucText,
        characterIds,
        positions,
        own,
        syncedDocumentRevision: doc.revision,
        rawLegacyBlock: true,
        updatedAt: nowIso,
    }
}

function parseLegacyPromptLibraryItems(raw: string | null): LegacyPromptLibraryItem[] {
    const parsed = parseJson<unknown>(raw)
    if (!parsed) return []
    if (Array.isArray(parsed)) return parsed.filter(isRecord) as LegacyPromptLibraryItem[]
    const unwrapped = unwrapZustandState(parsed)
    if (!unwrapped) return []
    const list = unwrapped.presets ?? unwrapped.items ?? unwrapped.promptPresets ?? unwrapped.entries
    if (Array.isArray(list)) return list.filter(isRecord) as LegacyPromptLibraryItem[]
    return []
}

function extractVirtualPresets(
    rawPresentation: string | null,
    rawLegacyScenes: string | null,
): LegacyScenePresetNode[] {
    const presState = unwrapZustandState(parseJson<unknown>(rawPresentation))
    const v1State = unwrapZustandState(parseJson<unknown>(rawLegacyScenes))

    const byId = new Map<string, LegacyScenePresetNode>()
    const ingest = (list: unknown): void => {
        if (!Array.isArray(list)) return
        for (const item of list) {
            if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string') continue
            const prev = byId.get(item.id)
            byId.set(item.id, {
                id: item.id,
                name: item.name,
                parentId: typeof item.parentId === 'string' ? item.parentId : prev?.parentId ?? null,
                archivedAt: (typeof item.archivedAt === 'number' || typeof item.archivedAt === 'string')
                    ? item.archivedAt
                    : prev?.archivedAt,
                scenes: Array.isArray(item.scenes) ? (item.scenes.filter(isRecord)) : prev?.scenes,
            })
        }
    }
    ingest(v1State?.presets)
    ingest(presState?.presets)
    return Array.from(byId.values())
}

function extractSceneDocuments(
    rawDocs: string | null,
    rawLegacyScenes: string | null,
): { readonly docs: SceneDocument[]; readonly hasExistingCollection: boolean } {
    if (rawDocs !== null) {
        const parsed = parseJson<{ readonly schemaVersion?: number; readonly documents?: SceneDocument[] }>(rawDocs)
        if (parsed?.schemaVersion === 1 && Array.isArray(parsed.documents)) {
            return { docs: structuredClone(parsed.documents), hasExistingCollection: true }
        }
        throw new Error('Corrupt or unsupported nai-blue-scene-documents collection; aborting workbench migration.')
    }
    const v1State = unwrapZustandState(parseJson<unknown>(rawLegacyScenes))
    if (v1State && Array.isArray(v1State.presets) && v1State.presets.length > 0) {
        throw new Error('Legacy scenes exist without V2 SceneDocument authority; aborting workbench migration.')
    }
    return { docs: [], hasExistingCollection: false }
}

interface ComputedMigrationPayload {
    readonly summary: WorkbenchMigrationPlanSummary
    readonly plannedDirs: readonly string[]
    readonly nextState: WorkbenchStateDocument
    readonly nextWorkbenchScenes: WorkbenchSceneCollection
    readonly nextPresets: PromptPresetCollection
    readonly nextFolderCollection: GenerationFolderDocumentCollection
    readonly nextSceneDocs: readonly SceneDocument[] | null
    readonly nextCharacterPromptsRaw: string | null
    readonly nextScenePresentationRaw: string | null
    readonly migrationMap: FolderMigrationMap
}

async function computeMigrationPayload(
    storage: WorkbenchPersistencePort,
    disk: WorkbenchDiskPort,
    nowIso: string,
): Promise<ComputedMigrationPayload> {
    const roots = await disk.getStorageRoots()
    const [
        rawGeneration,
        rawSceneDocs,
        rawLegacyScenes,
        rawPresentation,
        rawFolderDocs,
        rawLegacyPresets,
        rawPromptLibrary,
        rawCharPrompts,
    ] = await Promise.all([
        storage.getItem(MIGRATION_KEYS.generation),
        storage.getItem(MIGRATION_KEYS.sceneDocuments),
        storage.getItem(MIGRATION_KEYS.legacyScenes),
        storage.getItem(MIGRATION_KEYS.scenePresentation),
        storage.getItem(MIGRATION_KEYS.folderDocuments),
        storage.getItem(MIGRATION_KEYS.presets),
        storage.getItem(MIGRATION_KEYS.promptLibrary),
        storage.getItem(MIGRATION_KEYS.characterPrompts),
    ])

    // 1. Seed workbench global state from legacy single-image `nai-blue-generation`
    const genState = unwrapZustandState(parseJson<unknown>(rawGeneration))
    const baseState = createDefaultWorkbenchState(nowIso)
    const genResolution = isRecord(genState?.selectedResolution) ? genState.selectedResolution : null
    const seededShared = createDefaultWorkbenchParts({
        settings: {
            ...(typeof genState?.model === 'string' ? { model: genState.model } : {}),
            ...(typeof genState?.steps === 'number' ? { steps: genState.steps } : {}),
            ...(typeof genState?.cfgScale === 'number' ? { guidance: genState.cfgScale } : {}),
            ...(typeof genState?.cfgRescale === 'number' ? { rescale: genState.cfgRescale } : {}),
            ...(typeof genState?.sampler === 'string' ? { sampler: genState.sampler as typeof baseState.shared.settings.sampler } : {}),
            ...(typeof genState?.scheduler === 'string' ? { noise: genState.scheduler as typeof baseState.shared.settings.noise } : {}),
            ...(typeof genState?.variety === 'boolean' ? { variety: genState.variety } : {}),
            ...(typeof genState?.qualityToggle === 'boolean' ? { quality: legacyQualityToggleToPreset(genState.qualityToggle) } : {}),
            ...(typeof genState?.ucPreset === 'number' ? { ucPreset: ucPresetIndexToId(genState.ucPreset) } : {}),
            ...(typeof genState?.transparentBackground === 'boolean' ? { transparent: genState.transparentBackground } : {}),
        },
        size: {
            width: typeof genResolution?.width === 'number' ? genResolution.width : 832,
            height: typeof genResolution?.height === 'number' ? genResolution.height : 1216,
        },
    })

    // 2. Load existing GenerationFolderDocumentCollection (real folder authority)
    const { otherDocs: otherFolderDocs, activeDoc: folderDoc } = parseFolderDocumentCollection(rawFolderDocs)

    const foldersList: GenerationFolderV2[] = [...folderDoc.folders]
    if (!foldersList.some(f => f.id === DEFAULT_GENERATION_FOLDER_ID)) {
        foldersList.unshift(defaultGenerationFolderDocument().folders[0])
    }

    const folderById = new Map<string, GenerationFolderV2>(foldersList.map(f => [f.id, f]))
    const occupiedLowerPaths = new Set<string>()
    const legacyGenFolderToFolderId: Record<string, string> = {}
    for (const folder of foldersList) {
        const diskPath = resolveGenerationFolderDiskPath(folder.id, foldersList, roots.outputRoot)
        occupiedLowerPaths.add(normalizeDiskPath(diskPath).toLowerCase())
        legacyGenFolderToFolderId[folder.id] = folder.id
    }

    const plannedDirs: string[] = []
    const plannedDirSet = new Set<string>()
    const queueDir = (dir: string): void => {
        const norm = normalizeDiskPath(dir)
        if (!norm) return
        const lower = norm.toLowerCase()
        if (plannedDirSet.has(lower)) return
        plannedDirSet.add(lower)
        plannedDirs.push(norm)
    }

    // Ensure root output folder exists
    queueDir(roots.outputRoot)

    // 3. Migrate virtual ScenePresets & SceneDocuments (NEVER mutating existing SceneDocument records!)
    const { docs: sceneDocs, hasExistingCollection } = extractSceneDocuments(rawSceneDocs, rawLegacyScenes)
    const virtualPresets = extractVirtualPresets(rawPresentation, rawLegacyScenes)
    const virtualPresetById = new Map(virtualPresets.map(p => [p.id, p]))
    const docByPresetId = new Map(sceneDocs.map(d => [d.presetId, d]))

    const legacyPresetToFolderId: Record<string, string> = {}
    const folderUsageByPresetIds = new Map<string, Array<{ readonly presetId: string; readonly name: string }>>()
    const renamedFolders: FolderMigrationRenamedEntry[] = []
    const registeredFolderIds = new Set<string>([DEFAULT_GENERATION_FOLDER_ID])

    for (const folder of foldersList) {
        registeredFolderIds.add(folder.id)
    }

    const recordFolderUsage = (folderId: string, presetId: string, name: string): void => {
        const list = folderUsageByPresetIds.get(folderId) ?? []
        if (!list.some(item => item.presetId === presetId)) {
            list.push({ presetId, name })
            folderUsageByPresetIds.set(folderId, list)
        }
    }

    for (const vPreset of virtualPresets) {
        if (vPreset.archivedAt !== undefined) {
            // Archived virtual presets stay archived without creating active disk folders (ADR-021 #3 Rule 2).
            continue
        }
        const doc = docByPresetId.get(vPreset.id)
        const scenes = doc?.scenes ?? []
        const explicitFolderIds = [...new Set(
            scenes
                .map(s => s.generationFolderId)
                .filter((id): id is string => Boolean(id && id !== DEFAULT_GENERATION_FOLDER_ID && folderById.has(id))),
        )]

        if (explicitFolderIds.length > 0) {
            // Rule 1 & 3: scene already has explicit real GenerationFolderV2 — keep in place, never move images.
            const primaryFolderId = explicitFolderIds[0]
            legacyPresetToFolderId[vPreset.id] = primaryFolderId
            for (const fid of explicitFolderIds) {
                recordFolderUsage(fid, vPreset.id, vPreset.name)
                registeredFolderIds.add(fid)
            }
            continue
        }

        if (isDefaultScenePresetId(vPreset.id)) {
            legacyPresetToFolderId[vPreset.id] = DEFAULT_GENERATION_FOLDER_ID
            recordFolderUsage(DEFAULT_GENERATION_FOLDER_ID, vPreset.id, vPreset.name)
            continue
        }

        // Rule 2: user virtual folder using default/unset output folder → allocate real subfolder under outputRoot.
        const defaultRootId = virtualPresetById.has('scene-default') ? 'scene-default' : 'default'
        const chain = resolveVirtualFolderChain(vPreset.id, virtualPresetById, defaultRootId)
        const rawSegments = chain.length > 0 ? chain : [vPreset.name]
        const sanitizedSegments = rawSegments.map(seg => sanitizeDiskFolderSegment(seg))

        // Check whether the candidate path already exists as an unrelated directory on disk.
        const tentativePath = joinDiskPath(roots.outputRoot, ...sanitizedSegments.map(s => s.segment))
        const existingUnrelated = new Set<string>()
        if (!occupiedLowerPaths.has(tentativePath.toLowerCase()) && await disk.exists(tentativePath)) {
            existingUnrelated.add(tentativePath.toLowerCase())
        }

        const allocated = allocateUniqueFolderPath({
            baseDir: roots.outputRoot,
            segments: rawSegments,
            occupiedLowerPaths,
            existingUnrelatedLowerPaths: existingUnrelated,
        })

        // Register intermediate + leaf GenerationFolderV2 nodes under default root.
        let parentId: string = DEFAULT_GENERATION_FOLDER_ID
        let runningPath = normalizeDiskPath(roots.outputRoot)
        for (let i = 0; i < allocated.relativeSegments.length; i++) {
            const seg = allocated.relativeSegments[i]
            runningPath = joinDiskPath(runningPath, seg)
            const isLeaf = i === allocated.relativeSegments.length - 1
            const existingNode = foldersList.find(f =>
                f.parentId === parentId && f.pathSegment.toLowerCase() === seg.toLowerCase(),
            )
            if (existingNode) {
                parentId = existingNode.id
                queueDir(runningPath)
                continue
            }
            const newId = isLeaf
                ? `migrated-folder-${vPreset.id}`
                : `migrated-ancestor-${vPreset.id}-${i}`
            const node: GenerationFolderV2 = {
                id: newId,
                displayName: isLeaf ? vPreset.name : (rawSegments[i] ?? seg),
                pathSegment: seg,
                parentId,
                rootDirectory: null,
                useAbsolutePath: false,
                commonPrompt: '',
                autoUpload: false,
                r2ProfilePolicy: { mode: 'inherit' },
                r2BucketPolicy: { mode: 'inherit' },
                r2PrefixPolicy: { mode: 'inherit' },
            }
            foldersList.push(node)
            folderById.set(node.id, node)
            parentId = node.id
            queueDir(runningPath)
        }

        legacyPresetToFolderId[vPreset.id] = parentId
        registeredFolderIds.add(parentId)
        recordFolderUsage(parentId, vPreset.id, vPreset.name)

        const segmentChanged = sanitizedSegments.some(s => s.changed) || allocated.renamed
        if (segmentChanged) {
            renamedFolders.push({
                sourceName: rawSegments.join('/'),
                normalizedSegment: allocated.relativeSegments.join('/'),
                targetFolderId: parentId,
            })
        }
    }

    const mergedPresets: FolderMigrationMergedEntry[] = []
    for (const [folderId, users] of folderUsageByPresetIds.entries()) {
        if (users.length > 1) {
            for (const user of users) {
                mergedPresets.push({
                    legacyPresetId: user.presetId,
                    legacyPresetName: user.name,
                    targetFolderId: folderId,
                })
            }
        }
    }

    // Build SceneWorkbenchRecord for every existing 1.5.1 scene
    const workbenchSceneRecords: Record<string, SceneWorkbenchRecord> = {}
    let migratedSceneCount = 0
    for (const doc of sceneDocs) {
        for (const scene of doc.scenes) {
            workbenchSceneRecords[scene.id] = buildLegacySceneWorkbenchRecord(doc, scene, nowIso)
            migratedSceneCount += 1
        }
    }

    // 4. Migrate `nai-blue-presets` (Decision 7) + `nai-blue-prompt-library`
    const migratedPresets: PromptPresetRecord[] = []
    const presetLibFolders = new Set<string>([DEFAULT_LIBRARY_FOLDER_NAME])
    const legacyPresetState = unwrapZustandState(parseJson<unknown>(rawLegacyPresets))
    const rawPresetList = Array.isArray(legacyPresetState?.presets)
        ? (legacyPresetState.presets.filter(isRecord) as unknown as LegacyGenerationPreset[])
        : []
    const actionableLegacyPresets = rawPresetList.filter(p => !isUnmodifiedFactoryDefaultPreset(p))

    let legacyPresetsFolderId: string | null = null
    let legacyPresetsFolderPath: string | null = null
    let nextSceneDocs: SceneDocument[] | null = null
    let nextScenePresentationRaw: string | null = null

    if (actionableLegacyPresets.length > 0) {
        // Choose `<outputRoot>/옛 프리셋`, avoiding unrelated existing dir collision.
        const defaultLegacyDir = joinDiskPath(roots.outputRoot, LEGACY_PRESETS_FOLDER_NAME)
        const existsUnrelated = !occupiedLowerPaths.has(defaultLegacyDir.toLowerCase()) && await disk.exists(defaultLegacyDir)
        const folderSegment = existsUnrelated ? `${LEGACY_PRESETS_FOLDER_NAME} (마이그레이션)` : LEGACY_PRESETS_FOLDER_NAME
        const allocatedLegacy = allocateUniqueFolderPath({
            baseDir: roots.outputRoot,
            segments: [folderSegment],
            occupiedLowerPaths,
        })
        legacyPresetsFolderPath = allocatedLegacy.fullPath
        queueDir(legacyPresetsFolderPath)

        legacyPresetsFolderId = 'migrated-folder-legacy-presets'
        const legacyFolderNode: GenerationFolderV2 = {
            id: legacyPresetsFolderId,
            displayName: LEGACY_PRESETS_FOLDER_NAME,
            pathSegment: allocatedLegacy.relativeSegments[0],
            parentId: DEFAULT_GENERATION_FOLDER_ID,
            rootDirectory: null,
            useAbsolutePath: false,
            commonPrompt: '',
            autoUpload: false,
            r2ProfilePolicy: { mode: 'inherit' },
            r2BucketPolicy: { mode: 'inherit' },
            r2PrefixPolicy: { mode: 'inherit' },
        }
        foldersList.push(legacyFolderNode)
        folderById.set(legacyFolderNode.id, legacyFolderNode)
        registeredFolderIds.add(legacyPresetsFolderId)
        presetLibFolders.add(LEGACY_PRESETS_FOLDER_NAME)

        const usedLegacyPresetNames = new Set<string>()
        const usedLegacySceneNames = new Set<string>()
        const legacyPresetScenes: SceneAuthoringRecord[] = []

        for (let i = 0; i < actionableLegacyPresets.length; i++) {
            const legacy = actionableLegacyPresets[i]
            const combinedPrompt = [legacy.basePrompt, legacy.additionalPrompt, legacy.detailPrompt]
                .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
                .join(', ')
            const combinedUc = typeof legacy.negativePrompt === 'string' ? legacy.negativePrompt : ''

            const presetName = allocateUniqueLabel(legacy.name || `프리셋 ${i + 1}`, usedLegacyPresetNames)
            const promptPresetId = `migrated-preset-${legacy.id || i}`
            migratedPresets.push({
                id: promptPresetId,
                folder: LEGACY_PRESETS_FOLDER_NAME,
                name: presetName,
                prompt: combinedPrompt,
                uc: combinedUc,
                createdAt: nowIso,
                updatedAt: nowIso,
            })

            const sceneName = allocateUniqueLabel(legacy.name || `프리셋 ${i + 1}`, usedLegacySceneNames)
            const rawSceneId = `legacy-preset-scene-${(legacy.id || String(i)).trim() || String(i)}`
            const sceneId = legacyPresetScenes.some(s => s.id === rawSceneId) ? `${rawSceneId}-${i}` : rawSceneId
            const rawW = typeof legacy.selectedResolution?.width === 'number' && Number.isFinite(legacy.selectedResolution.width)
                ? Math.round(legacy.selectedResolution.width) : 832
            const rawH = typeof legacy.selectedResolution?.height === 'number' && Number.isFinite(legacy.selectedResolution.height)
                ? Math.round(legacy.selectedResolution.height) : 1216
            const width = rawW >= 64 && rawW <= 4096 ? rawW : 832
            const height = rawH >= 64 && rawH <= 4096 ? rawH : 1216
            const safeSteps = typeof legacy.steps === 'number' && Number.isFinite(legacy.steps) && legacy.steps >= 1 && legacy.steps <= 100
                ? Math.round(legacy.steps) : undefined
            const safeCfg = typeof legacy.cfgScale === 'number' && Number.isFinite(legacy.cfgScale) && legacy.cfgScale >= 0 && legacy.cfgScale <= 30
                ? legacy.cfgScale : undefined
            const safeRescale = typeof legacy.cfgRescale === 'number' && Number.isFinite(legacy.cfgRescale) && legacy.cfgRescale >= 0 && legacy.cfgRescale <= 1
                ? legacy.cfgRescale : undefined
            const safeUcPreset = typeof legacy.ucPreset === 'number' && Number.isInteger(legacy.ucPreset) && legacy.ucPreset >= 0 && legacy.ucPreset <= 4
                ? legacy.ucPreset : undefined

            const sceneAuthoring: SceneAuthoringRecord = {
                id: sceneId,
                name: sceneName,
                scenePrompt: combinedPrompt,
                prompts: {
                    base: '',
                    additional: combinedPrompt,
                    character: '',
                    negative: combinedUc,
                    characterNegative: '',
                },
                generation: {
                    ...(typeof legacy.model === 'string' && legacy.model.trim() ? { model: legacy.model } : {}),
                    ...(safeSteps !== undefined ? { steps: safeSteps } : {}),
                    ...(safeCfg !== undefined ? { cfgScale: safeCfg } : {}),
                    ...(safeRescale !== undefined ? { cfgRescale: safeRescale } : {}),
                    ...(typeof legacy.sampler === 'string' && legacy.sampler.trim() ? { sampler: legacy.sampler } : {}),
                    ...(typeof legacy.scheduler === 'string' && legacy.scheduler.trim() ? { scheduler: legacy.scheduler } : {}),
                    ...(typeof legacy.variety === 'boolean' ? { variety: legacy.variety } : {}),
                    ...(typeof legacy.qualityToggle === 'boolean' ? { qualityToggle: legacy.qualityToggle } : {}),
                    ...(safeUcPreset !== undefined ? { ucPreset: safeUcPreset } : {}),
                },
                width,
                height,
                generationFolderId: legacyPresetsFolderId,
                artifactRefs: [],
                createdAt: Date.parse(nowIso) + i,
            }
            legacyPresetScenes.push(sceneAuthoring)

            const dummyDoc: SceneDocument = {
                schemaVersion: 1,
                presetId: LEGACY_PRESETS_SCENE_DOC_ID,
                revision: 1,
                scenes: [sceneAuthoring],
                updatedAt: nowIso,
            }
            const wbRecord = buildLegacySceneWorkbenchRecord(dummyDoc, sceneAuthoring, nowIso)
            workbenchSceneRecords[sceneId] = {
                ...wbRecord,
                own: createDefaultWorkbenchParts({
                    settings: {
                        ...wbRecord.own.settings,
                        ...(legacy.transparentBackground !== undefined ? { transparent: legacy.transparentBackground } : {}),
                    },
                    size: { width, height },
                }),
            }
        }

        const legacyPresetsDoc: SceneDocument = {
            schemaVersion: 1,
            presetId: LEGACY_PRESETS_SCENE_DOC_ID,
            revision: 1,
            scenes: legacyPresetScenes,
            updatedAt: nowIso,
        }
        nextSceneDocs = [
            ...sceneDocs.filter(d => d.presetId !== LEGACY_PRESETS_SCENE_DOC_ID),
            legacyPresetsDoc,
        ]
        legacyPresetToFolderId[LEGACY_PRESETS_SCENE_DOC_ID] = legacyPresetsFolderId

        // Register `legacy-presets-scene-doc` shell in `nai-blue-scene-presentation` so MCP `hasPreset` discovers it cleanly.
        const presParsed = parseJson<Record<string, unknown>>(rawPresentation)
        const presInner = unwrapZustandState(presParsed) ?? {}
        const presList = Array.isArray(presInner.presets) ? [...presInner.presets] : []
        if (!presList.some(p => isRecord(p) && p.id === LEGACY_PRESETS_SCENE_DOC_ID)) {
            presList.push({
                id: LEGACY_PRESETS_SCENE_DOC_ID,
                name: LEGACY_PRESETS_FOLDER_NAME,
                createdAt: Date.parse(nowIso),
            })
        }
        const nextPresPayload = isRecord(presParsed) && isRecord(presParsed.state)
            ? { ...presParsed, state: { ...presParsed.state, presets: presList } }
            : { state: { ...presInner, presets: presList }, version: 0 }
        nextScenePresentationRaw = JSON.stringify(nextPresPayload)
    } else if (!hasExistingCollection && sceneDocs.length > 0) {
        nextSceneDocs = sceneDocs
    }

    // Migrate `nai-blue-prompt-library` entries into `기존 프롬프트` folder
    const promptLibItems = parseLegacyPromptLibraryItems(rawPromptLibrary)
    if (promptLibItems.length > 0) {
        presetLibFolders.add(LEGACY_PROMPT_LIBRARY_FOLDER_NAME)
        const usedLibNames = new Set<string>()
        for (let i = 0; i < promptLibItems.length; i++) {
            const item = promptLibItems[i]
            const name = allocateUniqueLabel(item.name ?? item.title ?? `프롬프트 ${i + 1}`, usedLibNames)
            migratedPresets.push({
                id: `migrated-promptlib-${item.id ?? i}`,
                folder: LEGACY_PROMPT_LIBRARY_FOLDER_NAME,
                name,
                prompt: item.prompt ?? item.text ?? '',
                uc: item.uc ?? item.negative ?? item.negativePrompt ?? '',
                createdAt: nowIso,
                updatedAt: nowIso,
            })
        }
    }

    // Queue parent + leaf real disk folders for Presets library so rollback can clean empty parents too.
    const libRoot = normalizeDiskPath(roots.presetsRoot).replace(/\/[^/]+$/, '')
    if (libRoot && libRoot !== normalizeDiskPath(roots.presetsRoot)) queueDir(libRoot)
    queueDir(roots.presetsRoot)
    for (const folderName of presetLibFolders) {
        queueDir(joinDiskPath(roots.presetsRoot, sanitizeDiskFolderSegment(folderName).segment))
    }

    // 5. Migrate `nai-blue-character-prompts` groups → Characters/<folder> real disk folders + flow/ucFlow
    const charLibFolders = new Set<string>([DEFAULT_LIBRARY_FOLDER_NAME])
    let migratedCharCount = 0
    let nextCharacterPromptsRaw: string | null = null

    const charParsed = parseJson<Record<string, unknown>>(rawCharPrompts)
    const charInner = unwrapZustandState(charParsed)
    if (charInner) {
        const groups = Array.isArray(charInner.groups) ? charInner.groups.filter(isRecord) : []
        const groupIdToFolder = new Map<string, string>()
        const usedGroupFolders = new Set<string>([DEFAULT_LIBRARY_FOLDER_NAME.toLowerCase()])

        for (const group of groups) {
            if (typeof group.id !== 'string' || typeof group.name !== 'string') continue
            const baseSeg = sanitizeDiskFolderSegment(group.name).segment
            let finalSeg = baseSeg
            let suffix = 2
            while (usedGroupFolders.has(finalSeg.toLowerCase())) {
                finalSeg = `${baseSeg}-${suffix}`
                suffix += 1
            }
            usedGroupFolders.add(finalSeg.toLowerCase())
            groupIdToFolder.set(group.id, finalSeg)
            charLibFolders.add(finalSeg)
        }

        const charPresets = Array.isArray(charInner.presets) ? charInner.presets.filter(isRecord) : []
        migratedCharCount = charPresets.length
        const upgradedPresets = charPresets.map(char => {
            const existingFolder = typeof char.folder === 'string' && char.folder.trim()
                ? sanitizeDiskFolderSegment(char.folder).segment
                : (typeof char.groupId === 'string' ? groupIdToFolder.get(char.groupId) : undefined) ?? DEFAULT_LIBRARY_FOLDER_NAME
            charLibFolders.add(existingFolder)
            const promptText = typeof char.prompt === 'string' ? char.prompt : ''
            const negText = typeof char.negative === 'string' ? char.negative : ''
            return {
                ...char,
                folder: existingFolder,
                flow: Array.isArray(char.flow) ? char.flow : parsePromptToFlow(promptText),
                ucFlow: Array.isArray(char.ucFlow) ? char.ucFlow : parsePromptToFlow(negText),
                ucUnpacked: Array.isArray(char.ucUnpacked) ? char.ucUnpacked : [],
            }
        })

        const upgradedInner = { ...charInner, presets: upgradedPresets }
        const nextCharPayload = isRecord(charParsed) && isRecord(charParsed.state)
            ? { ...charParsed, version: 3, state: upgradedInner }
            : { state: upgradedInner, version: 3 }
        nextCharacterPromptsRaw = JSON.stringify(nextCharPayload)
    }

    queueDir(roots.charactersRoot)
    for (const folderName of charLibFolders) {
        queueDir(joinDiskPath(roots.charactersRoot, sanitizeDiskFolderSegment(folderName).segment))
    }

    const sanitizedFoldersList: GenerationFolderV2[] = foldersList.map(f => ({
        ...f,
        displayName: isGenerationFolderName(f.displayName) ? f.displayName : (f.pathSegment || DEFAULT_GENERATION_FOLDER_NAME),
    }))
    const nextFolderDoc: GenerationFolderDocument = {
        ...folderDoc,
        revision: folderDoc.revision + (sanitizedFoldersList.length !== folderDoc.folders.length ? 1 : 0),
        folders: sanitizedFoldersList,
    }
    if (!isGenerationFolderDocument(nextFolderDoc)) {
        throw new Error('Computed GenerationFolderDocument failed validation; aborting workbench migration.')
    }
    const nextFolderCollection: GenerationFolderDocumentCollection = {
        schemaVersion: 1,
        documents: [...otherFolderDocs, nextFolderDoc].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId)),
    }

    const nextState: WorkbenchStateDocument = {
        ...baseState,
        base: typeof genState?.basePrompt === 'string' ? genState.basePrompt : '',
        uc: typeof genState?.negativePrompt === 'string' ? genState.negativePrompt : '',
        shared: seededShared,
        registeredFolderIds: Array.from(registeredFolderIds),
        libFolders: {
            preset: Array.from(presetLibFolders),
            character: Array.from(charLibFolders),
        },
        activeFolderId: DEFAULT_GENERATION_FOLDER_ID,
        activeSceneId: Object.keys(workbenchSceneRecords)[0] ?? null,
        updatedAt: nowIso,
    }

    const migrationMap: FolderMigrationMap = {
        schemaVersion: FOLDER_MIGRATION_MAP_SCHEMA_VERSION,
        legacyPresetToFolderId,
        legacyGenerationFolderToFolderId: legacyGenFolderToFolderId,
        legacyPresetsFolderId,
        mergedPresets,
        renamedFolders,
        migratedAt: nowIso,
    }

    const summary: WorkbenchMigrationPlanSummary = {
        plannedDirs,
        mergedPresets,
        renamedFolders,
        sceneCount: migratedSceneCount,
        legacyPresetCount: actionableLegacyPresets.length,
        promptLibraryCount: promptLibItems.length,
        characterCount: migratedCharCount,
        legacyPresetsFolderPath,
    }

    return {
        summary,
        plannedDirs,
        nextState,
        nextWorkbenchScenes: {
            schemaVersion: WORKBENCH_SCENES_SCHEMA_VERSION,
            records: workbenchSceneRecords,
        },
        nextPresets: {
            schemaVersion: PROMPT_PRESETS_SCHEMA_VERSION,
            presets: migratedPresets,
        },
        nextFolderCollection,
        nextSceneDocs,
        nextCharacterPromptsRaw,
        nextScenePresentationRaw,
        migrationMap,
    }
}

/** Pure dry-run preview listing all planned disk directories, merged presets, and renames. */
export async function planLegacyToWorkbenchMigration(input: {
    readonly storage: WorkbenchPersistencePort
    readonly disk: WorkbenchDiskPort
    readonly nowIso?: string
}): Promise<WorkbenchMigrationPlanSummary> {
    const payload = await computeMigrationPayload(
        input.storage,
        input.disk,
        input.nowIso ?? new Date().toISOString(),
    )
    return payload.summary
}

/**
 * Rolls back an interrupted or failed migration:
 * 1) Removes ONLY directories with `existedBefore === false` that are still empty (reverse order).
 * 2) Restores all IndexedDB target keys from the durable snapshot inside one atomic transaction.
 */
export async function rollbackMigrationFromJournal(input: {
    readonly storage: WorkbenchPersistencePort
    readonly disk: WorkbenchDiskPort
    readonly journal: WorkbenchMigrationJournal
    readonly restoreSnapshot?: boolean
    readonly error?: string
    readonly nowIso?: string
}): Promise<void> {
    // 1. Reverse-order removal of newly created EMPTY dirs only (existing or populated dirs are never deleted).
    const dirsToCheck = [...input.journal.dirs].reverse()
    for (const dirIntent of dirsToCheck) {
        if (dirIntent.existedBefore) continue
        try {
            if (await input.disk.exists(dirIntent.path) && await input.disk.isEmptyDir(dirIntent.path)) {
                await input.disk.removeEmptyDir(dirIntent.path)
            }
        } catch {
            // Best-effort cleanup of individual dir; never abort DB restore.
        }
    }

    // 2. Roll back DB state: before commit, only mark journal rolled-back and drop snapshot
    // (never overwrite keys with a stale snapshot over post-snapshot writes). When restoring on commit failure,
    // verify snapshot.runId matches journal.runId before applying entries.
    const restoreEntries: WorkbenchKeyValueEntry[] = []
    if (input.restoreSnapshot) {
        const rawSnapshot = await input.storage.getItem(MIGRATION_KEYS.snapshot)
        const snapshot = parseJson<DurableMigrationSnapshot>(rawSnapshot)
        if (snapshot?.runId === input.journal.runId && snapshot.entries) {
            for (const [key, value] of Object.entries(snapshot.entries)) {
                restoreEntries.push({ key, value })
            }
        }
    }

    const rolledBackJournal: WorkbenchMigrationJournal = {
        ...input.journal,
        phase: 'rolled-back',
        finishedAt: input.nowIso ?? new Date().toISOString(),
        ...(input.error ? { error: input.error } : {}),
    }
    restoreEntries.push({ key: MIGRATION_KEYS.journal, value: JSON.stringify(rolledBackJournal) })
    restoreEntries.push({ key: MIGRATION_KEYS.snapshot, value: null })

    await input.storage.commitTransaction(restoreEntries)
}

/**
 * Runs 1.5.1 → Workbench migration with durable snapshot, write-ahead disk journal,
 * single-transaction IndexedDB commit, failure rollback, and crash recovery.
 */
export async function runLegacyToWorkbenchMigration(input: {
    readonly storage: WorkbenchPersistencePort
    readonly disk: WorkbenchDiskPort
    readonly nowIso?: () => string
    readonly runId?: () => string
    readonly faultInjection?: MigrationFaultInjection
}): Promise<WorkbenchMigrationResult> {
    const now = input.nowIso ?? (() => new Date().toISOString())
    const makeRunId = input.runId ?? (() => `wb-mig-${Date.now()}`)
    let recoveredFromCrash = false

    // Step 1: Crash recovery / idempotency check via journal (completion is gated strictly on journal === 'committed')
    const existingJournal = parseJson<WorkbenchMigrationJournal>(
        await input.storage.getItem(MIGRATION_KEYS.journal),
    )
    if (existingJournal?.schemaVersion === WORKBENCH_MIGRATION_JOURNAL_SCHEMA_VERSION) {
        if (existingJournal.phase === 'committed') {
            await input.storage.removeItem(MIGRATION_KEYS.snapshot).catch(() => undefined)
            return { status: 'already-committed' }
        }
        if (existingJournal.phase === 'snapshot-written' || existingJournal.phase === 'mkdir-in-progress') {
            await rollbackMigrationFromJournal({
                storage: input.storage,
                disk: input.disk,
                journal: existingJournal,
                restoreSnapshot: false,
                error: 'Recovered from interrupted migration',
                nowIso: now(),
            })
            recoveredFromCrash = true
        }
    }

    const runId = makeRunId()
    const startedAt = now()

    // Step 3: Capture durable pre-migration snapshot FIRST (abort before touching disk if this fails)
    const snapshotEntries: Record<string, string | null> = {}
    try {
        if (input.faultInjection?.failOnSnapshot) {
            throw new Error('Injected snapshot write failure')
        }
        for (const key of SNAPSHOT_TARGET_KEYS) {
            snapshotEntries[key] = await input.storage.getItem(key)
        }
        const durableSnapshot: DurableMigrationSnapshot = {
            runId,
            capturedAt: startedAt,
            entries: snapshotEntries,
        }
        const initialJournal: WorkbenchMigrationJournal = {
            schemaVersion: WORKBENCH_MIGRATION_JOURNAL_SCHEMA_VERSION,
            runId,
            phase: 'snapshot-written',
            dirs: [],
            startedAt,
        }
        await input.storage.commitTransaction([
            { key: MIGRATION_KEYS.snapshot, value: JSON.stringify(durableSnapshot) },
            { key: MIGRATION_KEYS.journal, value: JSON.stringify(initialJournal) },
        ])
    } catch (error) {
        return {
            status: 'rolled-back',
            stage: 'snapshot',
            error: error instanceof Error ? error.message : String(error),
        }
    }

    let currentJournal: WorkbenchMigrationJournal = {
        schemaVersion: WORKBENCH_MIGRATION_JOURNAL_SCHEMA_VERSION,
        runId,
        phase: 'snapshot-written',
        dirs: [],
        startedAt,
    }

    // Step 4: Compute full migrated payload
    let payload: ComputedMigrationPayload
    try {
        payload = await computeMigrationPayload(input.storage, input.disk, startedAt)
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await rollbackMigrationFromJournal({
            storage: input.storage,
            disk: input.disk,
            journal: currentJournal,
            error: message,
            nowIso: now(),
        })
        return { status: 'rolled-back', stage: 'snapshot', error: message }
    }

    // Step 5: Write-ahead disk mkdir loop (record intent BEFORE each mkdir!)
    const dirIntents: MigrationDirIntent[] = []
    try {
        for (let i = 0; i < payload.plannedDirs.length; i++) {
            const dir = payload.plannedDirs[i]
            const existedBefore = await input.disk.exists(dir)
            dirIntents.push({ path: dir, existedBefore, status: 'planned' })
            currentJournal = {
                ...currentJournal,
                phase: 'mkdir-in-progress',
                dirs: [...dirIntents],
            }
            await input.storage.setItem(MIGRATION_KEYS.journal, JSON.stringify(currentJournal))

            if (input.faultInjection?.failOnMkdirIndex === i) {
                throw new Error(`Injected mkdir failure at index ${i}: ${dir}`)
            }
            if (!existedBefore) {
                await input.disk.mkdir(dir)
            }
            await input.disk.authorizeDirectory(dir)

            dirIntents[dirIntents.length - 1] = { path: dir, existedBefore, status: 'created' }
            currentJournal = {
                ...currentJournal,
                dirs: [...dirIntents],
            }
            await input.storage.setItem(MIGRATION_KEYS.journal, JSON.stringify(currentJournal))
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await rollbackMigrationFromJournal({
            storage: input.storage,
            disk: input.disk,
            journal: currentJournal,
            error: message,
            nowIso: now(),
        })
        return { status: 'rolled-back', stage: 'mkdir', error: message }
    }

    // Step 6: Single atomic IndexedDB readwrite transaction commit
    const committedJournal: WorkbenchMigrationJournal = {
        ...currentJournal,
        phase: 'committed',
        finishedAt: now(),
    }

    const commitEntries: WorkbenchKeyValueEntry[] = [
        { key: MIGRATION_KEYS.workbenchState, value: JSON.stringify(payload.nextState) },
        { key: MIGRATION_KEYS.workbenchScenes, value: JSON.stringify(payload.nextWorkbenchScenes) },
        { key: MIGRATION_KEYS.promptPresets, value: JSON.stringify(payload.nextPresets) },
        { key: MIGRATION_KEYS.folderDocuments, value: JSON.stringify(payload.nextFolderCollection) },
        { key: MIGRATION_KEYS.folderMigrationMap, value: JSON.stringify(payload.migrationMap) },
        { key: MIGRATION_KEYS.journal, value: JSON.stringify(committedJournal) },
        { key: MIGRATION_KEYS.snapshot, value: null },
    ]
    if (payload.nextSceneDocs !== null) {
        commitEntries.push({
            key: MIGRATION_KEYS.sceneDocuments,
            value: JSON.stringify({
                schemaVersion: 1,
                documents: [...payload.nextSceneDocs].sort((a, b) => a.presetId.localeCompare(b.presetId)),
            }),
        })
    }
    if (payload.nextCharacterPromptsRaw !== null) {
        commitEntries.push({
            key: MIGRATION_KEYS.characterPrompts,
            value: payload.nextCharacterPromptsRaw,
        })
    }
    if (payload.nextScenePresentationRaw !== null) {
        commitEntries.push({
            key: MIGRATION_KEYS.scenePresentation,
            value: payload.nextScenePresentationRaw,
        })
    }

    try {
        if (input.faultInjection?.failOnCommit) {
            throw new Error('Injected atomic IndexedDB commit failure')
        }
        await input.storage.commitTransaction(commitEntries)
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await rollbackMigrationFromJournal({
            storage: input.storage,
            disk: input.disk,
            journal: currentJournal,
            restoreSnapshot: true,
            error: message,
            nowIso: now(),
        })
        return { status: 'rolled-back', stage: 'commit', error: message }
    }

    return {
        status: 'committed',
        recoveredFromCrash,
        summary: payload.summary,
        migrationMap: payload.migrationMap,
    }
}
