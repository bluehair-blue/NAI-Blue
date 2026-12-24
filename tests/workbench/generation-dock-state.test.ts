import { beforeEach, describe, expect, it } from 'vitest'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

const shell = () => useWorkbenchShellStore.getState()
const initial = shell()

describe('generation dock state', () => {
    beforeEach(() => useWorkbenchShellStore.setState(initial, true))

    it('keeps the picked Scenes, search and rules while the mode changes', () => {
        shell().openDock('multi')
        shell().patchProductionUi({ pickedSceneIds: ['a', 'b'], sceneQuery: '봄', rulesOpen: true })
        shell().setDockMode('single')
        expect(shell().centerStageTab).toBe('gallery')
        shell().setDockMode('multi')
        expect(shell().centerStageTab).toBe('matrix')
        expect(shell().productionUi).toMatchObject({ pickedSceneIds: ['a', 'b'], sceneQuery: '봄', rulesOpen: true })
    })

    it('goes back from a drilldown to the list, and to what single mode was editing', () => {
        shell().openSheet('single')
        shell().openDockDrilldown({ kind: 'character', characterId: 'c' })
        expect(shell()).toMatchObject({ dockMode: 'multi', dockDrilldown: { kind: 'character', characterId: 'c' } })
        shell().exitDockDrilldown()
        expect(shell()).toMatchObject({ dockMode: 'multi', dockDrilldown: null })
        shell().setDockMode('single')
        expect(shell().sheetKind).toBe('single')
    })

    it('opens a Scene picked in the gallery in single mode, in front on narrow screens', () => {
        shell().openDock('multi', { openMobile: false })
        shell().openSheet('scene')
        expect(shell()).toMatchObject({ dockMode: 'single', sheetKind: 'scene', dockDrilldown: null, mobileDockOpen: true })
    })

    it('follows the gallery cursor without bringing the dock forward', () => {
        shell().followScene('a')
        expect(shell()).toMatchObject({ sheetKind: 'scene', mobileDockOpen: false })

        shell().openDockDrilldown({ kind: 'scene', sceneId: 'a' })
        shell().followScene('b')
        expect(shell().dockDrilldown).toEqual({ kind: 'scene', sceneId: 'b' })

        shell().openDockDrilldown({ kind: 'character', characterId: 'c' })
        shell().followScene('a')
        expect(shell().dockDrilldown).toEqual({ kind: 'character', characterId: 'c' })
    })
})