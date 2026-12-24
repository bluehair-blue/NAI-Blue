/**
 * Which Scenes a multi generation works on. The dock picks them and the center matrix applies characters to
 * them, so both read the same selection from the shell store.
 */

import { useCallback, useMemo } from 'react'
import type { ProductionSceneEntry } from '@/domain/production/types'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

export function useProductionSelection(scenes: readonly ProductionSceneEntry[]) {
    const ui = useWorkbenchShellStore(state => state.productionUi)
    const patch = useWorkbenchShellStore(state => state.patchProductionUi)

    const pickedSceneIds = useMemo(() => {
        const picked = new Set(ui.pickedSceneIds)
        return new Set(scenes.filter(scene => picked.has(scene.id)).map(scene => scene.id))
    }, [ui.pickedSceneIds, scenes])

    // Without a pick, characters are applied to the Scene the list cursor is on.
    const targetSceneIds = useMemo<readonly string[]>(() => {
        if (pickedSceneIds.size > 0) return [...pickedSceneIds]
        return ui.cursorSceneId && scenes.some(scene => scene.id === ui.cursorSceneId) ? [ui.cursorSceneId] : []
    }, [pickedSceneIds, ui.cursorSceneId, scenes])

    const toggleScene = useCallback((sceneId: string) => {
        patch(prev => ({
            cursorSceneId: sceneId,
            pickedSceneIds: prev.pickedSceneIds.includes(sceneId)
                ? prev.pickedSceneIds.filter(id => id !== sceneId)
                : [...prev.pickedSceneIds, sceneId],
        }))
    }, [patch])

    const toggleAllScenes = useCallback(() => {
        patch({ pickedSceneIds: pickedSceneIds.size === scenes.length ? [] : scenes.map(scene => scene.id) })
    }, [patch, pickedSceneIds, scenes])

    return { ui, patch, pickedSceneIds, targetSceneIds, toggleScene, toggleAllScenes }
}
