import { create } from 'zustand'
import type { SceneImageSource } from '@/application/scene/scene-image-source'
import type { ScenePreciseReference } from '@/application/scene/scene-precise-references'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import type { CompositionPlanHash } from '@/domain/composition/canonical-serialize'
import type { CompositionEngineIssue } from '@/domain/composition/engine'
import type { DeepReadonly } from '@/domain/composition/provenance'
import type {
    SceneCompositionMode,
    SceneCompositionRef,
} from '@/lib/composition/scene-adapter'
import type { MetadataMode } from '@/lib/generation-metadata'
import { generateRandomSeed } from '@/lib/utils'
import { DEFAULT_NAI_IMAGE_MODEL } from '@/services/nai/model-catalog'
import type { SceneArtifactRef } from '@/application/scene/scene-repository'

export type { SceneCompositionMode, SceneCompositionRef } from '@/lib/composition/scene-adapter'

export interface SceneImage {
    id: string
    url: string  // data:image/png;base64,... format
    timestamp: number
    isFavorite: boolean
}

export interface ScenePromptConfig {
    base: string
    additional: string
    character: string
    negative: string
    characterNegative: string
}

export interface SceneCharacterCaption {
    id: string
    name?: string
    prompt: string
    negative: string
    enabled: boolean
    /** NovelAI character-caption coordinates use normalized 0..1 image space. */
    position: { x: number; y: number }
}

export interface SceneGenerationConfig {
    model: string
    steps: number
    cfgScale: number
    cfgRescale: number
    sampler: string
    scheduler: string
    /** Provider compatibility fields are always normalized to false for Scene requests. */
    smea: false
    smeaDyn: false
    variety: boolean
    qualityToggle: boolean
    ucPreset: number
    transparentBackground?: boolean
    seed: number
    seedLocked: boolean
}

export const DEFAULT_SCENE_PROMPTS: ScenePromptConfig = {
    base: '',
    additional: '',
    character: '',
    negative: '',
    characterNegative: '',
}

export const DEFAULT_SCENE_GENERATION: SceneGenerationConfig = {
    model: DEFAULT_NAI_IMAGE_MODEL,
    steps: 28,
    cfgScale: 5,
    cfgRescale: 0,
    sampler: 'k_euler_ancestral',
    scheduler: 'karras',
    smea: false,
    smeaDyn: false,
    variety: false,
    qualityToggle: true,
    ucPreset: 0,
    seed: 0,
    seedLocked: false,
}

export interface SceneCard {
    id: string
    name: string
    scenePrompt: string
    /** Scene-owned prompt module. `scenePrompt` remains as an import/sync compatibility alias. */
    prompts?: Partial<ScenePromptConfig>
    /** Scene-owned character captions. Undefined promotes the legacy scalar character slots. */
    characterCaptions?: SceneCharacterCaption[]
    /** Enables per-caption coordinates for this Scene only. */
    characterPositionEnabled?: boolean
    /** Scene-owned generation parameters; Main prompt-panel changes never mutate this snapshot. */
    generation?: Partial<SceneGenerationConfig>
    queueCount: number  // Number of images to generate
    /** Saved authoring quantity for repeatable production; never a pending Queue entry or replay instruction. */
    productionCount?: number
    images: SceneImage[]  // Generated images for this scene
    width?: number
    height?: number
    /** Scene-level output policy; undefined keeps the global Settings policy for legacy cards. */
    metadataMode?: MetadataMode
    /** Optional shared generation-folder plan selected specifically for this scene. */
    generationFolderId?: string
    /** Scene-wide filename template. Empty/undefined keeps the resolved output policy. */
    filenameTemplate?: string
    /** Explicit Artifact-backed Image2Image input; null clears inherited source images. */
    imageSource?: SceneImageSource | null
    /** Artifact-backed Precise References; undefined inherits the global character references, null or [] uses none. */
    preciseReferences?: readonly ScenePreciseReference[] | null
    /** Explicit final text: retain spacing/order/repetitions through planning and transport. */
    promptTextMode?: 'standard' | 'verbatim'
    /** FIFO overrides aligned with pending queue entries; blanks inherit filenameTemplate. */
    queuedFileNames?: string[]
    excludePinned?: boolean // Rotation-only: skip pinned characters for this scene.
    compositionRef?: SceneCompositionRef
    /** Durable result links projected from SceneRepository; raw images stay presentation-only. */
    artifactRefs?: SceneArtifactRef[]
    createdAt: number
}

export interface SceneFolderTemplate {
    sourceSceneId: string
    sourceSceneName: string
    scenePrompt: string
    prompts: ScenePromptConfig
    characterCaptions?: SceneCharacterCaption[]
    characterPositionEnabled?: boolean
    generation: SceneGenerationConfig
    width?: number
    height?: number
    excludePinned?: boolean
    metadataMode?: MetadataMode
    filenameTemplate?: string
    compositionRef?: SceneCompositionRef
}

export interface SceneQueueClaim {
    scene: SceneCard
    filenameTemplate?: string
}

/** Follows a renamed Scene folder; paths may use either separator and any casing on Windows. */
function movedImageUrl(url: string, moved: { readonly from: string; readonly to: string }): string {
    const normalized = url.replace(/\\/g, '/')
    return normalized.toLowerCase().startsWith(`${moved.from.toLowerCase()}/`)
        ? `${moved.to}${normalized.slice(moved.from.length)}`
        : url
}

/** Old Scene cards remain readable while all new edits use the modular prompt shape. */
export function resolveScenePrompts(scene: Pick<SceneCard, 'scenePrompt' | 'prompts'>): ScenePromptConfig {
    return {
        ...DEFAULT_SCENE_PROMPTS,
        additional: scene.scenePrompt || '',
        ...scene.prompts,
    }
}

/**
 * New Scene cards own a caption array. Legacy cards are promoted lazily so old
 * persisted presets keep generating the same single character without a data migration.
 */
export function resolveSceneCharacterCaptions(
    scene: Pick<SceneCard, 'id' | 'name' | 'scenePrompt' | 'prompts' | 'characterCaptions'>,
): SceneCharacterCaption[] {
    if (scene.characterCaptions !== undefined) {
        return scene.characterCaptions.map(caption => ({
            ...caption,
            position: { ...caption.position },
        }))
    }

    const prompts = resolveScenePrompts(scene)
    if (!prompts.character.trim() && !prompts.characterNegative.trim()) return []
    return [{
        id: `scene:${scene.id}:character`,
        name: scene.name,
        prompt: prompts.character,
        negative: prompts.characterNegative,
        enabled: true,
        position: { x: 0.5, y: 0.5 },
    }]
}

export function resolveSceneGeneration(scene: Pick<SceneCard, 'generation'>): SceneGenerationConfig {
    return {
        ...DEFAULT_SCENE_GENERATION,
        ...scene.generation,
        // NAI 4.5 no longer accepts SMEA controls. Ignore stale persisted flags.
        smea: false,
        smeaDyn: false,
    }
}

export interface SceneCompositionRuntimeRecord {
    mode: SceneCompositionMode
    planHash?: DeepReadonly<CompositionPlanHash>
    warnings: readonly DeepReadonly<CompositionEngineIssue>[]
    errors: readonly DeepReadonly<CompositionEngineIssue>[]
}

export interface ScenePreset {
    id: string
    name: string
    scenes: SceneCard[]
    /** Presets remain the persistence contract while parentId turns them into Scene folders. */
    parentId?: string | null
    defaultTemplate?: SceneFolderTemplate
    createdAt: number
    /** Set while the preset sits in the archive (hidden from working lists and agents); absent means active. */
    archivedAt?: number
}

const visiblePresetCache = new WeakMap<readonly ScenePreset[], readonly ScenePreset[]>()
/** The presets a human works from. Cached per array so it is safe inside store selectors and memo dependencies. */
export function visibleScenePresets(presets: readonly ScenePreset[]): readonly ScenePreset[] {
    let visible = visiblePresetCache.get(presets)
    if (visible === undefined) {
        visible = presets.some(preset => preset.archivedAt !== undefined) ? presets.filter(preset => preset.archivedAt === undefined) : presets
        visiblePresetCache.set(presets, visible)
    }
    return visible
}

/** The given presets plus every descendant; parentId cycles from old data stop at visited nodes. */
export function scenePresetBranchIds(presets: readonly ScenePreset[], ids: Iterable<string>): Set<string> {
    const branch = new Set(ids)
    let changed = true
    while (changed) {
        changed = false
        presets.forEach(preset => {
            if (preset.parentId && branch.has(preset.parentId) && !branch.has(preset.id)) {
                branch.add(preset.id)
                changed = true
            }
        })
    }
    return branch
}

/** The presets one archive of ids hides: their branches without the default preset and without what is already archived. */
export function scenePresetsToArchive(presets: readonly ScenePreset[], ids: readonly string[]): Set<string> {
    const branch = scenePresetBranchIds(presets, ids.filter(id => id !== DEFAULT_PRESET_ID))
    // The default preset stays usable even when old data placed it under an archived folder.
    branch.delete(DEFAULT_PRESET_ID)
    // A descendant archived earlier keeps its own time, so restoring this branch leaves it archived.
    return new Set(presets.flatMap(preset => branch.has(preset.id) && preset.archivedAt === undefined ? [preset.id] : []))
}

/** The presets one restore of ids brings back: what was archived together with each, and its archived ancestors. */
export function scenePresetsToRestore(presets: readonly ScenePreset[], ids: readonly string[]): Set<string> {
    const byId = new Map(presets.map(preset => [preset.id, preset]))
    const restored = new Set<string>()
    for (const id of ids) {
        const target = byId.get(id)
        if (target?.archivedAt === undefined) continue
        // The branch that one archive action hid shares its time; older archives inside it stay.
        scenePresetBranchIds(presets, [id]).forEach(candidate => {
            if (byId.get(candidate)?.archivedAt === target.archivedAt) restored.add(candidate)
        })
        const visited = new Set([id])
        let parent = target.parentId ? byId.get(target.parentId) : undefined
        while (parent && !visited.has(parent.id)) {
            visited.add(parent.id)
            if (parent.archivedAt !== undefined) restored.add(parent.id)
            parent = parent.parentId ? byId.get(parent.parentId) : undefined
        }
    }
    return restored
}

/** Resolves the logical folder tree into the same path segments used by Scene output persistence. */
export function getScenePresetPathSegments(presets: readonly ScenePreset[], presetId: string): string[] {
    const byId = new Map(presets.map(preset => [preset.id, preset]))
    const visited = new Set<string>()
    const segments: string[] = []
    let current = byId.get(presetId)
    while (current && !visited.has(current.id)) {
        visited.add(current.id)
        segments.unshift(current.name || 'Default')
        current = current.parentId ? byId.get(current.parentId) : undefined
    }
    return segments
}

interface SceneState {
    presets: ScenePreset[]
    activePresetId: string | null
    /** Distinguishes first V1 bootstrap from an intentionally deleted presentation shell. */
    sceneAuthorityInitialized: boolean
    /** ID-only visibility overlay; legacy URLs/base64 remain solely in the preimage. */
    legacyImagePresentation: Record<string, { deleted?: true; favorite?: boolean }>

    // Actions - Presets
    addPreset: (name: string, parentId?: string | null) => string
    /** Hides presets and their descendants; never removes a preset, Scene document, result link or file. */
    archivePresets: (ids: readonly string[]) => void
    /** Brings back what each preset's archive action hid, plus any archived ancestors so it is reachable again. */
    restoreArchivedPresets: (ids: readonly string[]) => void

    // Actions - Scenes
    addScene: (presetId: string, name?: string) => string
    renameScene: (
        presetId: string,
        sceneId: string,
        name: string,
        /** Set when the Scene folder moved on disk with the name. */
        moved?: { readonly from: string; readonly to: string },
    ) => void
    updateScenePrompt: (presetId: string, sceneId: string, prompt: string) => void
    updateSceneSettings: (presetId: string, sceneId: string, settings: { width?: number, height?: number, excludePinned?: boolean, metadataMode?: MetadataMode, generationFolderId?: string | undefined }) => void
    consumeSceneGenerationSeed: (presetId: string, sceneId: string) => number
    getScene: (presetId: string, sceneId: string) => SceneCard | undefined

    // Actions - Queue
    setQueueCount: (presetId: string, sceneId: string, count: number) => void
    setSceneProductionCounts: (targets: readonly { presetId: string; sceneId: string }[], count: number) => void
    incrementQueue: (presetId: string, sceneId: string, count?: number) => void
    getQueuedScenes: (presetId: string) => SceneCard[]

    // Actions - Images
    addImageToScene: (
        presetId: string,
        sceneId: string,
        imageUrl: string,
        imageId?: string,
        isFavorite?: boolean,
    ) => void
    toggleFavorite: (presetId: string, sceneId: string, imageId: string) => void
    deleteImage: (presetId: string, sceneId: string, imageId: string) => void
    consumeSceneQueueEntries: (presetId: string, sceneId: string, count: number) => void

    // Generation Status
    isGenerating: boolean
    isCancelling: boolean  // True while active worker requests are aborting
    generationSessionId: number  // Incremented on each new generation session to invalidate old ones

    // Streaming State
    streamingSceneId: string | null
    streamingImage: string | null
    streamingProgress: number

    // History Refresh Trigger
    historyRefreshTrigger: number
    triggerHistoryRefresh: () => void

    // Multi-Select / Edit Mode
    isEditMode: boolean
    selectedSceneIds: string[]
    lastSelectedSceneId: string | null

    // Composition v2 rollout and transient worker diagnostics
    sceneCompositionMode: SceneCompositionMode
    sceneCompositionResults: Record<string, SceneCompositionRuntimeRecord>
    recordSceneCompositionResult: (sceneId: string, record: SceneCompositionRuntimeRecord) => void

    // Generation Progress
    completedCount: number
    totalQueuedCount: number
    setGenerationProgress: (completed: number, total: number) => void

    // Grid Layout
    gridColumns: number
    setGridColumns: (columns: number) => void
    thumbnailLayout: 'vertical' | 'horizontal'

    // Scroll Position (for returning from detail page)
    scrollPosition: number
    setScrollPosition: (position: number) => void
}

const DEFAULT_PRESET_ID = 'scene-default'
/** The preset that always exists: it cannot be deleted or archived and takes over when the active preset goes away. */
export const DEFAULT_SCENE_PRESET_ID = DEFAULT_PRESET_ID

const createDefaultPreset = (): ScenePreset => ({
    id: DEFAULT_PRESET_ID,
    name: '기본',
    scenes: [],
    parentId: null,
    createdAt: Date.now(),
})

const createSceneEntityId = (): string => `${Date.now()}-${crypto.randomUUID()}`
export const sceneImagePresentationKey = (presetId: string, sceneId: string, imageId: string): string => (
    JSON.stringify([presetId, sceneId, imageId])
)
function withoutImagePresentation(
    presentation: SceneState['legacyImagePresentation'],
    key: string,
): SceneState['legacyImagePresentation'] {
    if (!(key in presentation)) return presentation
    const next = { ...presentation }
    delete next[key]
    return next
}
const MAX_FILENAME_TEMPLATE_LENGTH = 180

function normalizeFilenameTemplate(value: string | undefined): string | undefined {
    const normalized = sanitizeFilenameTemplateInput(value)?.trim()
    return normalized || undefined
}

function sanitizeFilenameTemplateInput(value: string | undefined): string | undefined {
    const sanitized = value?.replace(/[\r\n]+/g, ' ').slice(0, MAX_FILENAME_TEMPLATE_LENGTH)
    return sanitized || undefined
}

function normalizeQueuedFileNames(values: readonly string[], count: number): string[] | undefined {
    const normalized = Array.from({ length: Math.max(0, count) }, (_, index) => (
        normalizeFilenameTemplate(values[index]) ?? ''
    ))
    return normalized.some(Boolean) ? normalized : undefined
}

/** Clones nested coordinates so duplicated Scenes and folder defaults never share mutable caption state. */
function cloneSceneCharacterCaptions(
    captions: readonly SceneCharacterCaption[] | undefined,
): SceneCharacterCaption[] | undefined {
    return captions?.map(caption => ({
        ...caption,
        position: { ...caption.position },
    }))
}

/** Template cloning isolates folder defaults from later edits to either the source or created Scene. */
function cloneSceneFolderTemplate(template: SceneFolderTemplate): SceneFolderTemplate {
    return {
        ...template,
        prompts: { ...template.prompts },
        characterCaptions: cloneSceneCharacterCaptions(template.characterCaptions),
        generation: { ...template.generation },
        ...(template.compositionRef === undefined
            ? {}
            : { compositionRef: structuredClone(template.compositionRef) }),
    }
}

function withoutSceneCompositionResult(
    records: Record<string, SceneCompositionRuntimeRecord>,
    sceneId: string,
): Record<string, SceneCompositionRuntimeRecord> {
    if (!(sceneId in records)) return records
    const next = { ...records }
    delete next[sceneId]
    return next
}

/**
 * Persists only the Scene navigation shell. Scene authoring and result links are
 * re-projected from SceneRepository, while queue/images/session data stay in memory.
 */
export function projectScenePresentationState(state: SceneState) {
    return {
        presets: state.presets.map(preset => ({
            id: preset.id,
            name: preset.name,
            scenes: [],
            parentId: preset.parentId,
            defaultTemplate: preset.defaultTemplate
                ? cloneSceneFolderTemplate(preset.defaultTemplate)
                : undefined,
            createdAt: preset.createdAt,
            // Only an archived preset gains the key, so active shells persist exactly as before.
            ...(preset.archivedAt === undefined ? {} : { archivedAt: preset.archivedAt }),
        })),
        activePresetId: state.activePresetId,
        sceneAuthorityInitialized: state.sceneAuthorityInitialized,
        legacyImagePresentation: { ...state.legacyImagePresentation },
        isEditMode: state.isEditMode,
        selectedSceneIds: [...state.selectedSceneIds],
        lastSelectedSceneId: state.lastSelectedSceneId,
        gridColumns: state.gridColumns,
        thumbnailLayout: state.thumbnailLayout,
        scrollPosition: state.scrollPosition,
        sceneCompositionMode: state.sceneCompositionMode,
    }
}

export const useSceneStore = create<SceneState>()(
    persist(
        (set, get) => ({
            presets: [createDefaultPreset()],
            activePresetId: DEFAULT_PRESET_ID,
            sceneAuthorityInitialized: false,
            legacyImagePresentation: {},
            sceneCompositionMode: 'v2',
            sceneCompositionResults: {},
            recordSceneCompositionResult: (sceneId, record) => set(state => ({
                sceneCompositionResults: {
                    ...state.sceneCompositionResults,
                    [sceneId]: {
                        ...record,
                        ...(record.planHash === undefined
                            ? {}
                            : { planHash: { ...record.planHash } }),
                        warnings: record.warnings.map(issue => ({
                            ...issue,
                            fieldPath: [...issue.fieldPath],
                        })),
                        errors: record.errors.map(issue => ({
                            ...issue,
                            fieldPath: [...issue.fieldPath],
                        })),
                    },
                },
            })),

            // Preset Actions
            addPreset: (name, parentId = null) => {
                const newPreset: ScenePreset = {
                    id: createSceneEntityId(),
                    name,
                    scenes: [],
                    parentId,
                    createdAt: Date.now(),
                }
                set(state => ({
                    presets: [...state.presets, newPreset],
                    activePresetId: newPreset.id,
                }))
                return newPreset.id
            },

            // Only the shell changes: each Scene array keeps its reference, so the Scene authority sees no edit.
            archivePresets: (ids) => set(state => {
                const archived = scenePresetsToArchive(state.presets, ids)
                if (archived.size === 0) return state
                const archivedAt = Date.now()
                return {
                    presets: state.presets.map(preset => archived.has(preset.id) ? { ...preset, archivedAt } : preset),
                    activePresetId: state.activePresetId !== null && archived.has(state.activePresetId)
                        ? DEFAULT_PRESET_ID
                        : state.activePresetId,
                }
            }),

            restoreArchivedPresets: (ids) => set(state => {
                const restored = scenePresetsToRestore(state.presets, ids)
                if (restored.size === 0) return state
                return {
                    presets: state.presets.map(preset => {
                        if (!restored.has(preset.id)) return preset
                        const { archivedAt: _archivedAt, ...active } = preset
                        return active
                    }),
                }
            }),

            // Scene Actions
            addScene: (presetId, name) => {
                const sceneId = createSceneEntityId()
                set(state => ({
                    presets: state.presets.map(p => {
                        if (p.id !== presetId) return p
                        const template = p.defaultTemplate
                        const newScene: SceneCard = {
                            id: sceneId,
                            name: name || `씬 ${p.scenes.length + 1}`,
                            scenePrompt: template?.scenePrompt ?? '',
                            prompts: template ? { ...template.prompts } : { ...DEFAULT_SCENE_PROMPTS },
                            characterCaptions: template
                                ? cloneSceneCharacterCaptions(template.characterCaptions) ?? []
                                : [],
                            characterPositionEnabled: template?.characterPositionEnabled === true,
                            generation: template ? { ...template.generation } : { ...DEFAULT_SCENE_GENERATION },
                            queueCount: 0,
                            images: [],
                            ...(template?.width === undefined ? {} : { width: template.width }),
                            ...(template?.height === undefined ? {} : { height: template.height }),
                            excludePinned: template?.excludePinned ?? false,
                            ...(template?.metadataMode === undefined ? {} : { metadataMode: template.metadataMode }),
                            ...(template?.filenameTemplate === undefined ? {} : { filenameTemplate: template.filenameTemplate }),
                            ...(template?.compositionRef === undefined
                                ? {}
                                : { compositionRef: structuredClone(template.compositionRef) }),
                            createdAt: Date.now(),
                        }
                        return { ...p, scenes: [...p.scenes, newScene] }
                    }),
                }))
                return sceneId
            },

            renameScene: (presetId, sceneId, name, moved) => set(state => ({
                presets: state.presets.map(preset => preset.id !== presetId ? preset : {
                    ...preset,
                    scenes: preset.scenes.map(scene => scene.id !== sceneId ? scene : {
                        ...scene,
                        name,
                        ...(moved === undefined ? {} : {
                            images: scene.images.map(image => ({ ...image, url: movedImageUrl(image.url, moved) })),
                        }),
                    }),
                }),
            })),

            updateScenePrompt: (presetId, sceneId, prompt) => set((state) => ({
                presets: state.presets.map((preset) =>
                    preset.id === presetId
                        ? {
                            ...preset,
                            scenes: preset.scenes.map((scene) =>
                                scene.id === sceneId
                                    ? {
                                        ...scene,
                                        scenePrompt: prompt,
                                        prompts: { ...resolveScenePrompts(scene), additional: prompt },
                                    }
                                    : scene
                            ),
                        }
                        : preset
                ),
                sceneCompositionResults: withoutSceneCompositionResult(state.sceneCompositionResults, sceneId),
            })),
            updateSceneSettings: (presetId, sceneId, settings) => set((state) => ({
                presets: state.presets.map((preset) =>
                    preset.id === presetId
                        ? {
                            ...preset,
                            scenes: preset.scenes.map((scene) =>
                                scene.id === sceneId ? { ...scene, ...settings } : scene
                            ),
                        }
                        : preset
                ),
                sceneCompositionResults: withoutSceneCompositionResult(state.sceneCompositionResults, sceneId),
            })),
            consumeSceneGenerationSeed: (presetId, sceneId) => {
                let consumedSeed: number | null = null
                set(state => {
                    const preset = state.presets.find(candidate => candidate.id === presetId)
                    const scene = preset?.scenes.find(candidate => candidate.id === sceneId)
                    if (scene === undefined) return state

                    const generation = resolveSceneGeneration(scene)
                    consumedSeed = generation.seed || generateRandomSeed()
                    const nextSeed = generation.seedLocked ? consumedSeed : generateRandomSeed()
                    if (generation.seed === nextSeed) return state

                    return {
                        presets: state.presets.map(candidate => candidate.id === presetId
                            ? {
                                ...candidate,
                                scenes: candidate.scenes.map(item => item.id === sceneId
                                    ? {
                                        ...item,
                                        generation: { ...generation, seed: nextSeed },
                                    }
                                    : item),
                            }
                            : candidate),
                        sceneCompositionResults: withoutSceneCompositionResult(state.sceneCompositionResults, sceneId),
                    }
                })
                return consumedSeed ?? generateRandomSeed()
            },

            getScene: (presetId, sceneId) => {
                const preset = get().presets.find(p => p.id === presetId)
                return preset?.scenes.find(s => s.id === sceneId)
            },

            // Queue Actions
            setQueueCount: (presetId, sceneId, count) => {
                const nextCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
                set(state => ({
                    presets: state.presets.map(p => p.id === presetId ? {
                        ...p,
                        scenes: p.scenes.map(scene => scene.id === sceneId ? {
                            ...scene, queueCount: nextCount,
                            queuedFileNames: normalizeQueuedFileNames(scene.queuedFileNames ?? [], nextCount),
                        } : scene),
                    } : p),
                }))
            },

            // Bulk editing visits each preset once and emits one persisted update, even for thousands of items.
            setSceneProductionCounts: (targets, count) => {
                if (!Number.isInteger(count) || count < 1 || count > 999) throw new RangeError('Production quantity must be 1–999')
                const byPreset = new Map<string, Set<string>>()
                for (const target of targets) {
                    const ids = byPreset.get(target.presetId) ?? new Set<string>()
                    ids.add(target.sceneId)
                    byPreset.set(target.presetId, ids)
                }
                if (byPreset.size === 0) return
                set(state => ({
                    presets: state.presets.map(p =>
                        byPreset.has(p.id)
                            ? {
                                ...p,
                                scenes: p.scenes.map(s =>
                                    byPreset.get(p.id)!.has(s.id)
                                        ? {
                                            ...s,
                                            productionCount: count,
                                        }
                                        : s
                                ),
                            }
                            : p
                    ),
                }))
            },

            incrementQueue: (presetId, sceneId, count = 1) => {
                const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
                if (safeCount === 0) return

                set(state => ({
                    presets: state.presets.map(p =>
                        p.id === presetId
                            ? {
                                ...p,
                                scenes: p.scenes.map(s =>
                                    s.id === sceneId ? { ...s, queueCount: s.queueCount + safeCount } : s
                                ),
                            }
                            : p
                    ),
                }))
            },

            consumeSceneQueueEntries: (presetId, sceneId, count) => {
                const consumedCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
                if (consumedCount === 0) return
                set(state => ({
                    presets: state.presets.map(preset => preset.id === presetId
                        ? {
                            ...preset,
                            scenes: preset.scenes.map(scene => {
                                if (scene.id !== sceneId) return scene
                                const nextCount = Math.max(0, scene.queueCount - consumedCount)
                                return {
                                    ...scene,
                                    queueCount: nextCount,
                                    queuedFileNames: normalizeQueuedFileNames(
                                        (scene.queuedFileNames ?? []).slice(consumedCount),
                                        nextCount,
                                    ),
                                }
                            }),
                        }
                        : preset),
                }))
            },

            getQueuedScenes: (presetId) => {
                const preset = get().presets.find(p => p.id === presetId)
                return preset?.scenes.filter(s => s.queueCount > 0) || []
            },

            // Image Actions
            addImageToScene: (presetId, sceneId, imageUrl, imageId, isFavorite = false) => {
                const timestamp = Date.now()
                const newImage: SceneImage = {
                    id: imageId ?? createSceneEntityId(),
                    url: imageUrl,
                    timestamp,
                    isFavorite,
                }
                
                // MEMORY OPTIMIZATION: Increased limit for heavy users (was 100)
                const MAX_IMAGES_PER_SCENE = 2000
                const presentationKey = sceneImagePresentationKey(presetId, sceneId, newImage.id)
                
                set(state => ({
                    presets: state.presets.map(p =>
                        p.id === presetId
                            ? {
                                ...p,
                                scenes: p.scenes.map(s => {
                                    if (s.id !== sceneId) return s
                                    
                                    // Add new image at the beginning (newest first)
                                    let updatedImages = [newImage, ...s.images.filter(image => image.id !== newImage.id)]
                                    
                                    // If over limit, remove oldest non-favorites
                                    if (updatedImages.length > MAX_IMAGES_PER_SCENE) {
                                        // Sort by timestamp descending to keep newest
                                        // Favorites are preserved separately
                                        const favorites = updatedImages.filter(img => img.isFavorite)
                                        const nonFavorites = updatedImages
                                            .filter(img => !img.isFavorite)
                                            .sort((a, b) => b.timestamp - a.timestamp)
                                        
                                        // Keep all favorites + newest non-favorites up to limit
                                        const keepCount = Math.max(0, MAX_IMAGES_PER_SCENE - favorites.length)
                                        // Merge back and sort by timestamp to maintain display order
                                        updatedImages = [...favorites, ...nonFavorites.slice(0, keepCount)]
                                            .sort((a, b) => b.timestamp - a.timestamp)
                                        
                                        console.warn(`[SceneStore] Scene ${s.name}: Trimmed to ${updatedImages.length} images (limit: ${MAX_IMAGES_PER_SCENE})`)
                                    }
                                    
                                    return { ...s, images: updatedImages }
                                }),
                            }
                            : p
                    ),
                    legacyImagePresentation: withoutImagePresentation(
                        state.legacyImagePresentation,
                        presentationKey,
                    ),
                }))
                // NOTE: Removed triggerHistoryRefresh() here.
                // HistoryPanel now uses the transient artifact lifecycle store,
                // so triggering a full directory rescan per image is no longer needed.
            },

            toggleFavorite: (presetId, sceneId, imageId) => {
                set(state => {
                    const scene = state.presets.find(preset => preset.id === presetId)
                        ?.scenes.find(candidate => candidate.id === sceneId)
                    const image = scene?.images.find(candidate => candidate.id === imageId)
                    const isArtifact = scene?.artifactRefs?.some(reference => reference.artifactId === imageId) === true
                    const key = sceneImagePresentationKey(presetId, sceneId, imageId)
                    return {
                    presets: state.presets.map(p =>
                        p.id === presetId
                            ? {
                                ...p,
                                scenes: p.scenes.map(s =>
                                    s.id === sceneId
                                        ? {
                                            ...s,
                                            images: s.images.map(img =>
                                                img.id === imageId
                                                    ? { ...img, isFavorite: !img.isFavorite }
                                                    : img
                                            ),
                                        }
                                        : s
                                ),
                            }
                            : p
                    ),
                    ...(!isArtifact && image !== undefined
                        ? {
                            legacyImagePresentation: {
                                ...state.legacyImagePresentation,
                                [key]: {
                                    ...state.legacyImagePresentation[key],
                                    favorite: !image.isFavorite,
                                },
                            },
                        }
                        : {}),
                }})
            },

            deleteImage: (presetId, sceneId, imageId) => {
                set(state => {
                    const scene = state.presets.find(preset => preset.id === presetId)
                        ?.scenes.find(candidate => candidate.id === sceneId)
                    const key = sceneImagePresentationKey(presetId, sceneId, imageId)
                    return {
                    presets: state.presets.map(p =>
                        p.id === presetId
                            ? {
                                ...p,
                                scenes: p.scenes.map(s =>
                                    s.id === sceneId
                                        ? { ...s, images: s.images.filter(img => img.id !== imageId) }
                                        : s
                                ),
                            }
                            : p
                    ),
                    ...(scene?.images.some(image => image.id === imageId)
                        ? {
                            legacyImagePresentation: {
                                ...state.legacyImagePresentation,
                                [key]: { deleted: true },
                            },
                        }
                        : {}),
                }})
            },

            isGenerating: false,
            isCancelling: false,
            generationSessionId: 0,

            streamingSceneId: null,
            streamingImage: null,
            streamingProgress: 0,

            // History Refresh Trigger
            historyRefreshTrigger: 0,
            triggerHistoryRefresh: () => set(state => ({ historyRefreshTrigger: state.historyRefreshTrigger + 1 })),

            // Multi-Select / Edit Mode Implementation
            isEditMode: false,
            selectedSceneIds: [],
            lastSelectedSceneId: null,

            // Generation Progress Implementation
            completedCount: 0,
            totalQueuedCount: 0,

            setGenerationProgress: (completed, total) => set({
                completedCount: completed,
                totalQueuedCount: total
            }),

            // Grid Layout
            gridColumns: 4,
            setGridColumns: (columns) => set({ gridColumns: columns }),
            thumbnailLayout: 'vertical' as const,

            // Scroll Position
            scrollPosition: 0,
            setScrollPosition: (position) => set({ scrollPosition: position }),
        }),
        {
            name: 'nai-blue-scene-presentation',
            storage: createJSONStorage(() => indexedDBStorage),
            partialize: projectScenePresentationState,
            onRehydrateStorage: () => (state, error) => {
                if (error) {
                    console.error('[SceneStore] Hydration failed:', error)
                    return
                }
                
                if (state) {
                    // Old rollout preferences must not select a retired generation path.
                    state.sceneCompositionMode = 'v2'
                    state.sceneCompositionResults = {}
                    // 복원 로그
                    const presetCount = state.presets?.length || 0
                    const totalScenes = state.presets?.reduce((sum, p) => sum + (p.scenes?.length || 0), 0) || 0
                    const totalImages = state.presets?.reduce((sum, p) => 
                        sum + p.scenes?.reduce((sSum, s) => sSum + (s.images?.length || 0), 0) || 0, 0) || 0
                    console.log(`[SceneStore] Hydrated: ${presetCount} presets, ${totalScenes} scenes, ${totalImages} images`)
                    
                    // MEMORY WARNING: Log if too many images
                    if (totalImages > 500) {
                        console.warn(`[SceneStore] Warning: ${totalImages} images loaded - consider clearing old images`)
                    }
                    
                    // 기본 프리셋 보장
                    if (!state.presets.find(p => p.id === DEFAULT_PRESET_ID)) {
                        console.log('[SceneStore] Adding default preset')
                        state.presets = [createDefaultPreset(), ...state.presets]
                    }
                    if (!state.activePresetId) {
                        state.activePresetId = DEFAULT_PRESET_ID
                    }

                    // Migration for pre-rotation scene records.
                    for (const preset of state.presets) {
                        for (const scene of preset.scenes || []) {
                            if (typeof scene.excludePinned !== 'boolean') {
                                scene.excludePinned = false
                            }
                        }
                    }
                    
                    // One default preset with no scenes is the valid first-run state;
                    // only an actual hydration error should be reported as data loss.
                }
            },
        }
    )
)
