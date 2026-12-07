import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDBStorage } from '@/lib/indexed-db'
import { getNaiModelCapabilityEntry } from '@/domain/generation/model-capability-table'
import { createDefaultSmartToolOptions } from '@/domain/smart-tools/catalog'
import { normalizeCanvasExpand } from '@/domain/smart-tools/inpaint-geometry'
import type {
    SmartToolId,
    SmartToolOptionsById,
} from '@/domain/smart-tools/types'

interface ToolsState {
    /** Incoming handoff image from Images right-click menu / History / Drop. */
    activeImage: string | null
    activeImageName: string | null
    activeImageSeq: number
    setActiveImage: (image: string | null, name?: string | null) => void

    /** Persisted Smart Tools workbench selections & per-tool options. */
    selectedToolId: SmartToolId
    setSelectedToolId: (toolId: SmartToolId) => void
    toolOptions: SmartToolOptionsById
    patchToolOptions: <K extends SmartToolId>(
        toolId: K,
        patch: Partial<SmartToolOptionsById[K]>,
    ) => void

    /** Legacy persisted fields kept in sync with toolOptions for 1.5.1 upgrade compatibility. */
    mosaicPixelSize: number
    setMosaicPixelSize: (size: number) => void
    mosaicBrushSize: number
    setMosaicBrushSize: (size: number) => void
    inpaintingBrushSize: number
    setInpaintingBrushSize: (size: number) => void
}

const DEFAULT_OPTIONS = createDefaultSmartToolOptions()

function mergeOptions(raw: Partial<SmartToolOptionsById> | undefined): SmartToolOptionsById {
    if (!raw || typeof raw !== 'object') return DEFAULT_OPTIONS
    return {
        inpaint: {
            ...DEFAULT_OPTIONS.inpaint,
            ...(raw.inpaint ?? {}),
            expand: normalizeCanvasExpand({
                ...DEFAULT_OPTIONS.inpaint.expand,
                ...(raw.inpaint?.expand ?? {}),
            }),
        },
        i2i: { ...DEFAULT_OPTIONS.i2i, ...(raw.i2i ?? {}) },
        mosaic: { ...DEFAULT_OPTIONS.mosaic, ...(raw.mosaic ?? {}) },
        upscale: {},
        enhance: (() => {
            const merged = { ...DEFAULT_OPTIONS.enhance, ...(raw.enhance ?? {}) }
            const entry = getNaiModelCapabilityEntry(merged.model)
            return {
                ...merged,
                model: entry?.capabilities.enhanceMax ? merged.model : DEFAULT_OPTIONS.enhance.model,
            }
        })(),
        lineart: {},
        sketch: {},
        colorize: { ...DEFAULT_OPTIONS.colorize, ...(raw.colorize ?? {}) },
        emotion: { ...DEFAULT_OPTIONS.emotion, ...(raw.emotion ?? {}) },
        declutter: {},
        'pixel-snap': { ...DEFAULT_OPTIONS['pixel-snap'], ...(raw['pixel-snap'] ?? {}) },
        'bg-removal': {},
        style: {},
    }
}

export const useToolsStore = create<ToolsState>()(
    persist(
        (set) => ({
            activeImage: null,
            activeImageName: null,
            activeImageSeq: 0,
            setActiveImage: (image, name = null) => set(state => ({
                activeImage: image,
                activeImageName: name,
                activeImageSeq: state.activeImageSeq + 1,
            })),

            selectedToolId: 'emotion',
            setSelectedToolId: (selectedToolId) => set({ selectedToolId }),

            toolOptions: DEFAULT_OPTIONS,
            patchToolOptions: (toolId, patch) => set(state => {
                const nextForTool = { ...state.toolOptions[toolId], ...patch }
                const nextOptions = { ...state.toolOptions, [toolId]: nextForTool } as SmartToolOptionsById
                return {
                    toolOptions: nextOptions,
                    ...(toolId === 'mosaic' && 'pixelSize' in patch && typeof patch.pixelSize === 'number'
                        ? { mosaicPixelSize: patch.pixelSize }
                        : {}),
                    ...(toolId === 'mosaic' && 'brush' in patch && typeof patch.brush === 'number'
                        ? { mosaicBrushSize: patch.brush }
                        : {}),
                    ...(toolId === 'inpaint' && 'brush' in patch && typeof patch.brush === 'number'
                        ? { inpaintingBrushSize: patch.brush }
                        : {}),
                }
            }),

            mosaicPixelSize: DEFAULT_OPTIONS.mosaic.pixelSize,
            setMosaicPixelSize: (size) => set(state => ({
                mosaicPixelSize: size,
                toolOptions: {
                    ...state.toolOptions,
                    mosaic: { ...state.toolOptions.mosaic, pixelSize: size },
                },
            })),

            mosaicBrushSize: DEFAULT_OPTIONS.mosaic.brush,
            setMosaicBrushSize: (size) => set(state => ({
                mosaicBrushSize: size,
                toolOptions: {
                    ...state.toolOptions,
                    mosaic: { ...state.toolOptions.mosaic, brush: size },
                },
            })),

            inpaintingBrushSize: DEFAULT_OPTIONS.inpaint.brush,
            setInpaintingBrushSize: (size) => set(state => ({
                inpaintingBrushSize: size,
                toolOptions: {
                    ...state.toolOptions,
                    inpaint: { ...state.toolOptions.inpaint, brush: size },
                },
            })),
        }),
        {
            name: 'nai-blue-tools',
            storage: createJSONStorage(() => indexedDBStorage),
            partialize: (state) => ({
                selectedToolId: state.selectedToolId,
                toolOptions: state.toolOptions,
                mosaicPixelSize: state.mosaicPixelSize,
                mosaicBrushSize: state.mosaicBrushSize,
                inpaintingBrushSize: state.inpaintingBrushSize,
            }),
            merge: (persisted, current) => {
                const raw = (persisted ?? {}) as Partial<ToolsState>
                const mergedOptions = mergeOptions(raw.toolOptions)
                return {
                    ...current,
                    ...raw,
                    toolOptions: {
                        ...mergedOptions,
                        mosaic: {
                            ...mergedOptions.mosaic,
                            pixelSize: raw.toolOptions?.mosaic?.pixelSize ?? raw.mosaicPixelSize ?? mergedOptions.mosaic.pixelSize,
                            brush: raw.toolOptions?.mosaic?.brush ?? raw.mosaicBrushSize ?? mergedOptions.mosaic.brush,
                        },
                        inpaint: {
                            ...mergedOptions.inpaint,
                            brush: raw.toolOptions?.inpaint?.brush ?? raw.inpaintingBrushSize ?? mergedOptions.inpaint.brush,
                        },
                    },
                }
            },
        },
    ),
)
