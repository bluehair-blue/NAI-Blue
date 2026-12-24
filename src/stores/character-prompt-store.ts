import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import type {
    PromptFlowEntry,
    UcFlowEntry,
    WorkbenchRefImageItem,
} from '@/domain/workbench/types'
import {
    migrateCharacterPromptPersistedState,
} from '@/lib/composition/character-prompt-migration'
export {
    migrateCharacterPromptIds,
    migrateCharacterPromptPersistedState,
} from '@/lib/composition/character-prompt-migration'
export type {
    CharacterIdMigrationEntry,
    CharacterIdMigrationResult,
    MigratedCharacterPromptPersistedState as CharacterPromptPersistedState,
} from '@/lib/composition/character-prompt-migration'

export interface CharacterPreset {
    id: string
    name: string
    prompt: string
    negative: string
    image?: string // Base64 or URL
    groupId?: string // Group/folder ID (legacy v2)
    /** Real disk library folder name under NAI_Blue_Library/Characters (v3, ADR-021 #2). */
    folder?: string
    /** Prompt/UC flow entries for unified editor and preset linking (v3, Decision 21). */
    flow?: readonly PromptFlowEntry[]
    ucFlow?: readonly UcFlowEntry[]
    ucUnpacked?: readonly string[]
    /** Per-character Precise Reference settings (v3, ADR-021 #10). */
    precise?: boolean
    preciseStrength?: number
    refImages?: readonly WorkbenchRefImageItem[]
}

export interface CharacterGroup {
    id: string
    name: string
    collapsed: boolean // 폴더 접기 상태
    colorIndex: number // 폴더 색상 인덱스 (FOLDER_COLORS)
}

export interface CharacterPrompt {
    id: string
    name?: string         // Character name (optional)
    presetId?: string // Link to origin preset
    groupId?: string  // Folder groupId for stage organization
    prompt: string        // Character-specific tags
    negative: string      // Character-specific negative tags
    enabled: boolean
    position: { x: number, y: number }  // 0-1 coordinates (0,0 = top-left, 1,1 = bottom-right)
}

interface CharacterPromptState {
    characters: CharacterPrompt[]
    presets: CharacterPreset[]
    groups: CharacterGroup[]
    positionEnabled: boolean // 위치 기능 활성화 여부

    // Presets (Library)
    addPreset: (data: Partial<CharacterPreset> & Omit<CharacterPreset, 'id'>) => void
    updatePreset: (id: string, data: Partial<CharacterPreset>) => void
}

export const useCharacterPromptStore = create<CharacterPromptState>()(
    persist(
        set => ({
            characters: [],
            presets: [],
            groups: [],
            positionEnabled: false, // 기본값: 비활성화

            // Preset Actions
            addPreset: (data) => {
                const newId = data.id || (Date.now().toString() + Math.random().toString(36).substr(2, 9))
                set(state => ({
                    presets: [...state.presets, { ...data, id: newId } as CharacterPreset]
                }))
            },

            updatePreset: (id, data) => {
                set(state => ({
                    presets: state.presets.map(p =>
                        p.id === id ? { ...p, ...data } : p
                    )
                }))
            },
        }),
        {
            name: 'nai-blue-character-prompts',
            storage: createJSONStorage(() => indexedDBStorage),
            version: 3,
            migrate: (persistedState) => {
                const base = migrateCharacterPromptPersistedState(persistedState)
                const rawPresets = Array.isArray((persistedState as { presets?: unknown })?.presets)
                    ? ((persistedState as { presets: Array<Record<string, unknown>> }).presets)
                    : []
                const rawById = new Map(
                    rawPresets
                        .filter(item => typeof item?.id === 'string')
                        .map(item => [item.id as string, item]),
                )
                const mergedPresets = (base.presets as CharacterPreset[]).map(preset => {
                    const raw = rawById.get(preset.id)
                    if (!raw) return preset
                    return {
                        ...preset,
                        ...(typeof raw.folder === 'string' ? { folder: raw.folder } : {}),
                        ...(Array.isArray(raw.flow) ? { flow: raw.flow as PromptFlowEntry[] } : {}),
                        ...(Array.isArray(raw.ucFlow) ? { ucFlow: raw.ucFlow as UcFlowEntry[] } : {}),
                        ...(Array.isArray(raw.ucUnpacked) ? { ucUnpacked: raw.ucUnpacked as string[] } : {}),
                        ...(typeof raw.precise === 'boolean' ? { precise: raw.precise } : {}),
                        ...(typeof raw.preciseStrength === 'number' ? { preciseStrength: raw.preciseStrength } : {}),
                        ...(Array.isArray(raw.refImages) ? { refImages: raw.refImages as WorkbenchRefImageItem[] } : {}),
                    }
                })
                return {
                    ...base,
                    presets: mergedPresets,
                } as unknown as CharacterPromptState
            },
            // 데이터 보호: hydration 후 검증
            onRehydrateStorage: () => (state, error) => {
                if (error) {
                    console.error('[CharacterPromptStore] Hydration failed:', error)
                    return
                }
                
                if (state) {
                    const preserved = new Map(
                        (state.presets ?? []).map(preset => [preset.id, preset]),
                    )
                    const migrated = migrateCharacterPromptPersistedState(state)
                    state.characters = migrated.characters as CharacterPrompt[]
                    state.presets = (migrated.presets as CharacterPreset[]).map(preset => {
                        const prev = preserved.get(preset.id)
                        if (!prev) return preset
                        return {
                            ...preset,
                            ...(prev.folder !== undefined ? { folder: prev.folder } : {}),
                            ...(prev.flow !== undefined ? { flow: prev.flow } : {}),
                            ...(prev.ucFlow !== undefined ? { ucFlow: prev.ucFlow } : {}),
                            ...(prev.ucUnpacked !== undefined ? { ucUnpacked: prev.ucUnpacked } : {}),
                            ...(prev.precise !== undefined ? { precise: prev.precise } : {}),
                            ...(prev.preciseStrength !== undefined ? { preciseStrength: prev.preciseStrength } : {}),
                            ...(prev.refImages !== undefined ? { refImages: prev.refImages } : {}),
                        }
                    })
                    state.groups = migrated.groups as CharacterGroup[]
                    state.positionEnabled = migrated.positionEnabled

                    // 정상 복원 로그
                    const presetCount = state.presets?.length || 0
                    const charCount = state.characters?.length || 0
                    const groupCount = state.groups?.length || 0
                    console.log(`[CharacterPromptStore] Hydrated: ${presetCount} presets, ${charCount} characters, ${groupCount} groups`)
                    
                    // Empty collections are the valid first-run state. The
                    // hydration error branch above remains the actionable loss signal.
                }
            },
            // 저장할 필드 명시
            partialize: (state) => ({
                characters: state.characters,
                presets: state.presets,
                groups: state.groups,
                positionEnabled: state.positionEnabled,
            }),
        }
    )
)
