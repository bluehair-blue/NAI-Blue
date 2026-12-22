/**
 * Pure domain types for the Phase 3 workbench data model (ADR-021).
 *
 * Dependencies: domain/generation/model-capability-table.ts only.
 * Interacts with: domain/workbench/{prompt-flow,prompt-randomizer,folder-tree}.ts,
 * application/workbench/*, stores/workbench-data-store.ts, lib/auto-backup.ts.
 * Why: keeps scene workbench extensions, prompt/UC flows, prompt presets,
 * folder migration maps, and portable folder references decoupled from
 * SceneAuthoringRecord v1 MCP authority.
 */

import type {
    NaiNoiseScheduleId,
    NaiPromptMode,
    NaiQualityPresetId,
    NaiSamplerId,
    NaiUcPresetId,
} from '@/domain/generation/model-capability-table'

import type { SceneOutputSettings } from '@/domain/image-output/output-naming'

export const WORKBENCH_STATE_SCHEMA_VERSION = 1 as const
export const WORKBENCH_SCENES_SCHEMA_VERSION = 1 as const
export const PROMPT_PRESETS_SCHEMA_VERSION = 1 as const
export const FOLDER_MIGRATION_MAP_SCHEMA_VERSION = 1 as const
export const WORKBENCH_MIGRATION_JOURNAL_SCHEMA_VERSION = 1 as const

export const LEGACY_PRESETS_SCENE_DOC_ID = 'legacy-presets-scene-doc' as const
export const DEFAULT_LIBRARY_FOLDER_NAME = '미분류' as const
export const LEGACY_PRESETS_FOLDER_NAME = '옛 프리셋' as const
export const LEGACY_PROMPT_LIBRARY_FOLDER_NAME = '기존 프롬프트' as const

export type FlowChannel = 'prompt' | 'uc'

export type PromptFlowEntry =
    | { readonly kind: 'base' }
    | { readonly kind: 'preset'; readonly presetId: string }
    | { readonly kind: 'tag'; readonly text: string }
    | { readonly kind: 'break' }

export type UcFlowEntry =
    | { readonly kind: 'globalUc' }
    | { readonly kind: 'preset'; readonly presetId: string }
    | { readonly kind: 'tag'; readonly text: string }
    | { readonly kind: 'break' }

export type FlowEntry = PromptFlowEntry | UcFlowEntry

export type WorkbenchPartKey = 'settings' | 'refs' | 'size'

export type WorkbenchGridCell =
    | 'A1' | 'A2' | 'A3' | 'A4' | 'A5'
    | 'B1' | 'B2' | 'B3' | 'B4' | 'B5'
    | 'C1' | 'C2' | 'C3' | 'C4' | 'C5'
    | 'D1' | 'D2' | 'D3' | 'D4' | 'D5'
    | 'E1' | 'E2' | 'E3' | 'E4' | 'E5'

export type CharacterPositionValue =
    | 'auto'
    | WorkbenchGridCell
    | { readonly x: number; readonly y: number }

export type WorkbenchRefKind = 'precise' | 'vibe' | 'i2i'

export interface WorkbenchRefImageItem {
    readonly id: string
    readonly name: string
    /** Content-addressed reference asset ID (sha256:...) stored outside scenes/state docs. */
    readonly assetId?: string
    readonly enabled?: boolean
    readonly width?: number
    readonly height?: number
    readonly filePath?: string
    readonly encodedVibePath?: string
    readonly cacheKey?: string
    readonly thumbnail?: string
    readonly artifactId?: string
    readonly contentChecksum?: string
    readonly referenceType?: string
    readonly strength?: number
    readonly fidelity?: number
    readonly preferSameOutfit?: boolean
    readonly informationExtracted?: number
    /** Cache keys (`<modelId>@<ieFixed2>`) already encoded in the vibe cache store. */
    readonly encodedKeys?: readonly string[]
    /** True when imported from a `.naiv4vibe` without an embedded source image (cannot be re-encoded). */
    readonly preEncodedOnly?: boolean
}

export interface WorkbenchSettingsPart {
    readonly model: string
    readonly mode: NaiPromptMode
    readonly quality: NaiQualityPresetId
    readonly transparent: boolean
    readonly ucPreset: NaiUcPresetId
    readonly steps: number
    readonly guidance: number
    readonly sampler: NaiSamplerId
    readonly noise: NaiNoiseScheduleId
    readonly variety: boolean
    readonly rescale: number
}

export interface WorkbenchRefsPart {
    readonly precise: boolean
    readonly preciseStrength: number
    readonly preciseImages: readonly WorkbenchRefImageItem[]
    readonly vibe: boolean
    readonly vibeStrength: number
    readonly vibeNormalizeStrength?: boolean
    readonly vibeImages: readonly WorkbenchRefImageItem[]
    readonly i2i: boolean
    readonly i2iStrength: number
    readonly i2iNoise?: number
    readonly i2iImages: readonly WorkbenchRefImageItem[]
}

export interface WorkbenchSizePart {
    readonly width: number
    readonly height: number
}

export interface WorkbenchParts {
    readonly settings: WorkbenchSettingsPart
    readonly refs: WorkbenchRefsPart
    readonly size: WorkbenchSizePart
}

export interface WorkbenchRunRules {
    readonly order: 'character' | 'scene'
    readonly delay: 'none' | 'fixed' | 'random'
    readonly fixed: number
    readonly min: number
    readonly max: number
    readonly retry: number
    readonly streak: number
    readonly sub: 'none' | 'character' | 'scene'
}

export type GalleryViewMode = 'grid' | 'list'
export type GalleryContentMode = 'scenes' | 'images'
export type GalleryGridCols = 2 | 4 | 8

export interface WorkbenchLibFolders {
    readonly preset: readonly string[]
    readonly character: readonly string[]
}

export interface WorkbenchStateDocument {
    readonly schemaVersion: typeof WORKBENCH_STATE_SCHEMA_VERSION
    readonly base: string
    readonly uc: string
    readonly shared: WorkbenchParts
    readonly pins: readonly WorkbenchPartKey[]
    readonly count: number
    readonly seed: string
    readonly run: WorkbenchRunRules
    readonly registeredFolderIds: readonly string[]
    readonly libFolders: WorkbenchLibFolders
    readonly activeFolderId: string | null
    readonly activeSceneId: string | null
    readonly view: GalleryViewMode
    readonly galleryMode: GalleryContentMode
    readonly galleryCols: GalleryGridCols
    readonly collapsedFolderIds: readonly string[]
    /** Scene folder, naming rule and conflict policy per Scene id (ADR-023), apart from Scene authoring data. */
    readonly sceneOutputs?: Readonly<Record<string, SceneOutputSettings>>
    /** Destination folder of the single-image mode; null follows the open folder. */
    readonly singleImageFolderId?: string | null
    readonly updatedAt: string
}

/**
 * Scene-scoped workbench authoring state stored in `nai-blue-workbench-scenes`
 * so `SceneAuthoringRecord` v1 strict validation and MCP content hashes remain untouched.
 */
export interface SceneWorkbenchRecord {
    readonly sceneId: string
    readonly presetId: string
    readonly flow: readonly PromptFlowEntry[]
    readonly ucFlow: readonly UcFlowEntry[]
    readonly baseUnpacked: boolean
    readonly globalUcUnpacked: boolean
    readonly ucUnpacked: readonly string[]
    readonly prompt: string
    readonly uc: string
    readonly characterIds: readonly string[]
    readonly positions: Readonly<Record<string, CharacterPositionValue>>
    readonly own: WorkbenchParts
    /** Last SceneDocument.revision synced with this workbench record (for MCP patch detection). */
    readonly syncedDocumentRevision: number
    /** True when migrated from 1.5.1 as intact raw blocks without tag-splitting round-trips. */
    readonly rawLegacyBlock?: boolean
    readonly updatedAt: string
}

export interface WorkbenchSceneCollection {
    readonly schemaVersion: typeof WORKBENCH_SCENES_SCHEMA_VERSION
    readonly records: Readonly<Record<string, SceneWorkbenchRecord>>
}

/** Reusable prompt+UC preset (ADR-021 #10, Decision 7/19/21). */
export interface PromptPresetRecord {
    readonly id: string
    readonly folder: string
    readonly name: string
    readonly prompt: string
    readonly uc: string
    readonly createdAt: string
    readonly updatedAt: string
}

export interface PromptPresetCollection {
    readonly schemaVersion: typeof PROMPT_PRESETS_SCHEMA_VERSION
    readonly presets: readonly PromptPresetRecord[]
}

/** Workbench character authoring extension stored in character-prompt-store v3. */
export interface WorkbenchCharacterRecord {
    readonly id: string
    readonly folder: string
    readonly name: string
    readonly prompt: string
    readonly uc: string
    readonly flow: readonly PromptFlowEntry[]
    readonly ucFlow: readonly UcFlowEntry[]
    readonly ucUnpacked: readonly string[]
    readonly cover: string
    readonly precise: boolean
    readonly preciseStrength: number
    readonly refImages: readonly WorkbenchRefImageItem[]
    readonly createdAt: string
    readonly updatedAt: string
}

export interface TrashFlowRestoreLink {
    readonly ownerKind: 'scene' | 'character'
    readonly ownerId: string
    readonly flowIndex: number
    readonly ucFlowIndex?: number
    readonly wasUcUnpacked?: boolean
}

export interface FolderMigrationMergedEntry {
    readonly legacyPresetId: string
    readonly legacyPresetName: string
    readonly targetFolderId: string
}

export interface FolderMigrationRenamedEntry {
    readonly sourceName: string
    readonly normalizedSegment: string
    readonly targetFolderId: string
}

/** Persisted mapping used by Phase 4 image index migration (keyed by folderId for portability). */
export interface FolderMigrationMap {
    readonly schemaVersion: typeof FOLDER_MIGRATION_MAP_SCHEMA_VERSION
    readonly legacyPresetToFolderId: Readonly<Record<string, string>>
    readonly legacyGenerationFolderToFolderId: Readonly<Record<string, string>>
    readonly legacyPresetsFolderId: string | null
    readonly mergedPresets: readonly FolderMigrationMergedEntry[]
    readonly renamedFolders: readonly FolderMigrationRenamedEntry[]
    readonly migratedAt: string
}

export interface MigrationDirIntent {
    readonly path: string
    readonly existedBefore: boolean
    readonly status: 'planned' | 'created'
}

export interface WorkbenchMigrationJournal {
    readonly schemaVersion: typeof WORKBENCH_MIGRATION_JOURNAL_SCHEMA_VERSION
    readonly runId: string
    readonly phase: 'snapshot-written' | 'mkdir-in-progress' | 'committed' | 'rolled-back'
    readonly dirs: readonly MigrationDirIntent[]
    readonly startedAt: string
    readonly finishedAt?: string
    readonly error?: string
}

/** Backup/export serialization format for portable folder paths (ADR-021 #9). */
export type PortableFolderRef =
    | {
        readonly kind: 'relative'
        readonly root: 'output' | 'presets' | 'characters'
        readonly relPath: string
    }
    | {
        readonly kind: 'external'
        readonly originalPath: string
        readonly fallbackRelPath: string
    }

export const DEFAULT_WORKBENCH_SETTINGS_PART: Readonly<WorkbenchSettingsPart> = Object.freeze({
    model: 'nai-diffusion-4-5-full',
    mode: 'anime',
    quality: 'standard',
    transparent: false,
    ucPreset: 'heavy',
    steps: 23,
    guidance: 5,
    sampler: 'k_euler_ancestral',
    noise: 'karras',
    variety: false,
    rescale: 0,
})

export const DEFAULT_WORKBENCH_REFS_PART: Readonly<WorkbenchRefsPart> = Object.freeze({
    precise: false,
    preciseStrength: 1,
    preciseImages: [],
    vibe: false,
    vibeStrength: 0.6,
    vibeNormalizeStrength: true,
    vibeImages: [],
    i2i: false,
    i2iStrength: 0.7,
    i2iNoise: 0,
    i2iImages: [],
})

export const DEFAULT_WORKBENCH_SIZE_PART: Readonly<WorkbenchSizePart> = Object.freeze({
    width: 832,
    height: 1216,
})

export const DEFAULT_WORKBENCH_RUN_RULES: Readonly<WorkbenchRunRules> = Object.freeze({
    order: 'character',
    delay: 'none',
    fixed: 2,
    min: 1,
    max: 4,
    retry: 2,
    streak: 3,
    sub: 'none',
})

export function createDefaultWorkbenchParts(patch?: {
    readonly settings?: Partial<WorkbenchSettingsPart>
    readonly refs?: Partial<WorkbenchRefsPart>
    readonly size?: Partial<WorkbenchSizePart>
}): WorkbenchParts {
    return {
        settings: { ...DEFAULT_WORKBENCH_SETTINGS_PART, ...patch?.settings },
        refs: {
            ...DEFAULT_WORKBENCH_REFS_PART,
            ...patch?.refs,
            preciseImages: [...(patch?.refs?.preciseImages ?? [])],
            vibeImages: [...(patch?.refs?.vibeImages ?? [])],
            i2iImages: [...(patch?.refs?.i2iImages ?? [])],
        },
        size: { ...DEFAULT_WORKBENCH_SIZE_PART, ...patch?.size },
    }
}

export function createDefaultWorkbenchState(nowIso = new Date().toISOString()): WorkbenchStateDocument {
    return {
        schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION,
        base: '',
        uc: '',
        shared: createDefaultWorkbenchParts(),
        pins: ['settings', 'refs'],
        count: 1,
        seed: '',
        run: { ...DEFAULT_WORKBENCH_RUN_RULES },
        registeredFolderIds: [],
        libFolders: {
            preset: [DEFAULT_LIBRARY_FOLDER_NAME],
            character: [DEFAULT_LIBRARY_FOLDER_NAME],
        },
        activeFolderId: null,
        activeSceneId: null,
        view: 'grid',
        galleryMode: 'scenes',
        galleryCols: 4,
        collapsedFolderIds: [],
        updatedAt: nowIso,
    }
}
