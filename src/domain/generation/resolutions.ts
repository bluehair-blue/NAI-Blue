/**
 * Official NovelAI resolution presets and silent 3MP 64-step clamp rules (Phase 0 matrix §3).
 *
 * Dependencies: none (pure domain).
 * Interacts with: EditorBlock Step 5, workbench-scene-generation, unit tests.
 */

export const MIN_RESOLUTION_DIM = 64
export const MAX_RESOLUTION_DIM = 4096
export const RESOLUTION_STEP = 64
export const MAX_RESOLUTION_PIXELS = 3_145_728

export type OfficialResolutionGroup = 'normal' | 'large' | 'wallpaper' | 'small'
export type OfficialResolutionOrientation = 'portrait' | 'landscape' | 'square'

export interface OfficialResolutionPreset {
    readonly id: string
    readonly group: OfficialResolutionGroup
    readonly groupLabel: string
    readonly orientation: OfficialResolutionOrientation
    readonly label: string
    readonly width: number
    readonly height: number
}

export const OFFICIAL_RESOLUTION_PRESETS: readonly OfficialResolutionPreset[] = Object.freeze([
    // Normal (Opus free: <= 1,048,576 px)
    { id: 'normal-portrait', group: 'normal', groupLabel: 'Normal', orientation: 'portrait', label: 'Normal 세로', width: 832, height: 1216 },
    { id: 'normal-landscape', group: 'normal', groupLabel: 'Normal', orientation: 'landscape', label: 'Normal 가로', width: 1216, height: 832 },
    { id: 'normal-square', group: 'normal', groupLabel: 'Normal', orientation: 'square', label: 'Normal 정사각', width: 1024, height: 1024 },
    // Large
    { id: 'large-portrait', group: 'large', groupLabel: 'Large', orientation: 'portrait', label: 'Large 세로', width: 1024, height: 1536 },
    { id: 'large-landscape', group: 'large', groupLabel: 'Large', orientation: 'landscape', label: 'Large 가로', width: 1536, height: 1024 },
    { id: 'large-square', group: 'large', groupLabel: 'Large', orientation: 'square', label: 'Large 정사각', width: 1472, height: 1472 },
    // Wallpaper (no Square option on official web)
    { id: 'wallpaper-portrait', group: 'wallpaper', groupLabel: 'Wallpaper', orientation: 'portrait', label: 'Wallpaper 세로', width: 1088, height: 1920 },
    { id: 'wallpaper-landscape', group: 'wallpaper', groupLabel: 'Wallpaper', orientation: 'landscape', label: 'Wallpaper 가로', width: 1920, height: 1088 },
    // Small (Opus free)
    { id: 'small-portrait', group: 'small', groupLabel: 'Small', orientation: 'portrait', label: 'Small 세로', width: 512, height: 768 },
    { id: 'small-landscape', group: 'small', groupLabel: 'Small', orientation: 'landscape', label: 'Small 가로', width: 768, height: 512 },
    { id: 'small-square', group: 'small', groupLabel: 'Small', orientation: 'square', label: 'Small 정사각', width: 640, height: 640 },
])

/**
 * Snaps a raw pixel dimension to NovelAI's 64-pixel step grid matching official web:
 * non-multiples round UP to the next 64 multiple (e.g., 100 -> 128, 32 -> 64),
 * clamped to [64, 4096].
 */
export function snapOfficialResolutionDimension(value: number): number {
    if (!Number.isFinite(value)) return MIN_RESOLUTION_DIM
    const ceiled = Math.ceil(value / RESOLUTION_STEP) * RESOLUTION_STEP
    return Math.max(MIN_RESOLUTION_DIM, Math.min(MAX_RESOLUTION_DIM, ceiled))
}

/**
 * Applies official web silent 3,145,728 px area clamp:
 * snaps both sides to 64-step bounds and silently shrinks the non-edited axis
 * when width * height exceeds MAX_RESOLUTION_PIXELS.
 */
export function clampOfficialResolutionPair(
    width: number,
    height: number,
    editedAxis: 'width' | 'height' = 'width',
): { readonly width: number; readonly height: number } {
    let nextW = snapOfficialResolutionDimension(width)
    let nextH = snapOfficialResolutionDimension(height)

    if (nextW * nextH > MAX_RESOLUTION_PIXELS) {
        if (editedAxis === 'width') {
            const maxH = Math.floor(MAX_RESOLUTION_PIXELS / nextW / RESOLUTION_STEP) * RESOLUTION_STEP
            nextH = Math.max(MIN_RESOLUTION_DIM, Math.min(MAX_RESOLUTION_DIM, maxH))
            if (nextW * nextH > MAX_RESOLUTION_PIXELS) {
                const maxW = Math.floor(MAX_RESOLUTION_PIXELS / nextH / RESOLUTION_STEP) * RESOLUTION_STEP
                nextW = Math.max(MIN_RESOLUTION_DIM, Math.min(MAX_RESOLUTION_DIM, maxW))
            }
        } else {
            const maxW = Math.floor(MAX_RESOLUTION_PIXELS / nextH / RESOLUTION_STEP) * RESOLUTION_STEP
            nextW = Math.max(MIN_RESOLUTION_DIM, Math.min(MAX_RESOLUTION_DIM, maxW))
            if (nextW * nextH > MAX_RESOLUTION_PIXELS) {
                const maxH = Math.floor(MAX_RESOLUTION_PIXELS / nextW / RESOLUTION_STEP) * RESOLUTION_STEP
                nextH = Math.max(MIN_RESOLUTION_DIM, Math.min(MAX_RESOLUTION_DIM, maxH))
            }
        }
    }

    return { width: nextW, height: nextH }
}

export function findOfficialResolutionPreset(width: number, height: number): OfficialResolutionPreset | null {
    return OFFICIAL_RESOLUTION_PRESETS.find(p => p.width === width && p.height === height) ?? null
}
