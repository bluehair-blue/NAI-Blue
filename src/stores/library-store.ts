import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'

export interface LibraryItem {
    id: string
    name: string
    path: string
    width: number
    height: number
    createdAt: number
    generationFolderId?: string | null
    format?: 'png' | 'webp'
    sidecarPath?: string | null
    r2JobIds?: readonly string[]
    r2Status?: 'not-requested' | 'queued' | 'uploaded' | 'pending-or-failed'
    // Stack support
    isStack?: boolean
    stackItems?: LibraryItem[]  // Items inside this stack (only if isStack=true)
}

interface LibraryState {
    items: LibraryItem[]
    draggedSource: { name: string, path: string } | null
    gridColumns: number

    // Edit Mode (Multi-Select)
    isEditMode: boolean
    selectedItemIds: string[]
    lastSelectedItemId: string | null
    setItems: (items: LibraryItem[]) => void

    // Current Stack View (for navigation into a stack)
    currentStackId: string | null
}

export const useLibraryStore = create<LibraryState>()(
    persist(
        set => ({
            items: [],
            draggedSource: null,
            gridColumns: 4,

            // Edit Mode State
            isEditMode: false,
            selectedItemIds: [],
            lastSelectedItemId: null,

            // Current Stack View
            currentStackId: null,

            setItems: (items) => set({ items }),
        }),
        {
            name: 'nai-blue-library',
            storage: createJSONStorage(() => indexedDBStorage),
            partialize: (state) => ({ items: state.items, gridColumns: state.gridColumns }), // Don't persist draggedSource, editMode, selection
        }
    )
)
