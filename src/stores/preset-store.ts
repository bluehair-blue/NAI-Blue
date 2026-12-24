import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import {
    configureMainParamsPresetReader,
    useGenerationStore,
} from '@/services/generation/generation-runtime-store'
import { indexedDBStorage } from '@/lib/indexed-db'
import {
    DEFAULT_GENERATION_PRESET_ID,
    GENERATION_PRESET_STORE_VERSION,
    createDefaultGenerationPreset,
    migrateGenerationPresetPersistedState,
    normalizeLegacyGenerationPreset,
    type MigratedPresetPersistedState,
    type NormalizedGenerationPreset,
} from '@/lib/composition/preset-store-migration'

export const DEFAULT_PRESET_ID = DEFAULT_GENERATION_PRESET_ID
export const createDefaultPreset = createDefaultGenerationPreset
export const normalizeLegacyPreset = normalizeLegacyGenerationPreset
export const migratePresetPersistedState = migrateGenerationPresetPersistedState
export type Preset = NormalizedGenerationPreset
export type PresetPersistedState = MigratedPresetPersistedState

export type PresetWorkingCopy = Pick<Preset,
    | 'basePrompt'
    | 'additionalPrompt'
    | 'detailPrompt'
    | 'negativePrompt'
    | 'model'
    | 'steps'
    | 'cfgScale'
    | 'cfgRescale'
    | 'sampler'
    | 'scheduler'
    | 'smea'
    | 'smeaDyn'
    | 'variety'
    | 'qualityToggle'
    | 'ucPreset'
    | 'transparentBackground'
    | 'selectedResolution'
>

const WORKING_COPY_FIELDS = [
    'basePrompt', 'additionalPrompt', 'detailPrompt', 'negativePrompt',
    'model', 'steps', 'cfgScale', 'cfgRescale',
    'sampler', 'scheduler', 'smea', 'smeaDyn', 'variety',
    'qualityToggle', 'ucPreset', 'transparentBackground', 'selectedResolution',
] as const

function workingCopyFromPreset(preset: Preset): PresetWorkingCopy {
    return Object.fromEntries(WORKING_COPY_FIELDS.map(field => [field, preset[field]])) as PresetWorkingCopy
}

function workingCopyFromGenerationStore(): PresetWorkingCopy {
    const generation = useGenerationStore.getState()
    return Object.fromEntries(WORKING_COPY_FIELDS.map(field => [field, generation[field]])) as PresetWorkingCopy
}

function workingCopiesEqual(left: PresetWorkingCopy | null, right: PresetWorkingCopy | null): boolean {
    if (left === null || right === null) return left === right
    return WORKING_COPY_FIELDS.every(field => {
        if (field === 'selectedResolution') {
            return left.selectedResolution.label === right.selectedResolution.label
                && left.selectedResolution.width === right.selectedResolution.width
                && left.selectedResolution.height === right.selectedResolution.height
        }
        return left[field] === right[field]
    })
}

interface PresetState {
    presets: Preset[]
    activePresetId: string
    /** The editable generation draft; it never mutates the saved preset by itself. */
    workingCopy: PresetWorkingCopy | null
    /** Last explicitly saved snapshot used by dirty/revert UI. */
    savedSnapshot: PresetWorkingCopy | null
    dirty: boolean
    trackWorkingCopy: () => void
    replacePresetFromExternal: (preset: Preset) => void
    upsertPresetFromSync: (preset: Preset) => void
}

export const usePresetStore = create<PresetState>()(
    persist(
        (set, get) => ({
            presets: [createDefaultPreset()],
            activePresetId: DEFAULT_PRESET_ID,
            workingCopy: workingCopyFromPreset(createDefaultPreset()),
            savedSnapshot: workingCopyFromPreset(createDefaultPreset()),
            dirty: false,

            trackWorkingCopy: () => {
                const workingCopy = workingCopyFromGenerationStore()
                set(state => ({
                    workingCopy,
                    dirty: !workingCopiesEqual(workingCopy, state.savedSnapshot),
                }))
            },

            /**
             * Agent Workspace validates the full replacement before reaching the
             * store. Preserving identity/default metadata keeps preset persistence
             * and the active generation draft aligned after an external edit.
             */
            replacePresetFromExternal: (preset) => {
                const current = get().presets.find(entry => entry.id === preset.id)
                if (!current) throw new Error(`Preset not found: ${preset.id}`)
                const replacement: Preset = {
                    ...preset,
                    id: current.id,
                    createdAt: current.createdAt,
                    isDefault: current.isDefault,
                }
                const active = get().activePresetId === replacement.id
                const snapshot = workingCopyFromPreset(replacement)
                set(state => ({
                    presets: state.presets.map(entry => entry.id === replacement.id ? replacement : entry),
                    ...(active ? {
                        workingCopy: snapshot,
                        savedSnapshot: snapshot,
                        dirty: false,
                    } : {}),
                }))
                if (active) useGenerationStore.getState().applyPreset(replacement)
            },

            /**
             * LAN sync depends on the same normalized preset schema and
             * generation-store batch apply as local selection. Existing IDs are
             * replaced, remote IDs are appended, and the active draft changes
             * only when its own preset changed.
             */
            upsertPresetFromSync: (preset) => {
                const normalized = normalizeLegacyPreset(preset)
                const active = get().activePresetId === normalized.id
                set(state => {
                    const index = state.presets.findIndex(entry => entry.id === normalized.id)
                    const current = index < 0 ? null : state.presets[index]
                    const replacement: Preset = {
                        ...normalized,
                        ...(current?.isDefault === true || normalized.id === DEFAULT_PRESET_ID
                            ? { isDefault: true }
                            : { isDefault: undefined }),
                    }
                    const presets = [...state.presets]
                    if (index < 0) presets.push(replacement)
                    else presets[index] = replacement
                    const snapshot = active ? workingCopyFromPreset(replacement) : null
                    return {
                        presets,
                        ...(snapshot === null ? {} : {
                            workingCopy: snapshot,
                            savedSnapshot: snapshot,
                            dirty: false,
                        }),
                    }
                })
                if (active) useGenerationStore.getState().applyPreset(normalized)
            },
        }),
        {
            name: 'nai-blue-presets',
            storage: createJSONStorage(() => indexedDBStorage),
            version: GENERATION_PRESET_STORE_VERSION,
            migrate: (persistedState) => (
                migratePresetPersistedState(persistedState) as unknown as PresetState
            ),
            // Ensure default preset exists and migrate old presets missing new fields
            onRehydrateStorage: () => (state) => {
                if (state) {
                    const migrated = migratePresetPersistedState(state)
                    state.presets = migrated.presets
                    state.activePresetId = migrated.activePresetId
                    const activePreset = migrated.presets.find(preset => preset.id === migrated.activePresetId)
                        ?? migrated.presets[0]
                    const snapshot = activePreset ? workingCopyFromPreset(activePreset) : null
                    state.workingCopy = snapshot
                    state.savedSnapshot = snapshot
                    state.dirty = false
                }
            }
        }
    )
)

// The generation runtime reads one immutable-at-use preset snapshot through
// this composition seam; neither module imports the other in both directions.
configureMainParamsPresetReader(() => {
    const { presets, activePresetId } = usePresetStore.getState()
    return { presets, activePresetId }
})

let stopPresetSync: (() => void) | null = null

/**
 * Startup owns this subscription so importing the store cannot silently mutate
 * saved presets. The listener updates only the working-copy projection and dirty
 * flag; Save/Revert remain explicit user commands.
 */
export function startPresetSync(): () => void {
    stopPresetSync?.()
    usePresetStore.getState().trackWorkingCopy()
    stopPresetSync = useGenerationStore.subscribe((state, previous) => {
        const changed = WORKING_COPY_FIELDS.some(field => state[field] !== previous[field])
        if (changed) usePresetStore.getState().trackWorkingCopy()
    })
    return () => {
        stopPresetSync?.()
        stopPresetSync = null
    }
}
