import { beforeEach, describe, expect, it } from 'vitest'
import { shouldHideTrayRunCta } from '@/components/shell/AppShell'
import { createEmptyProductionPlan } from '@/domain/production/types'
import { createDefaultWorkbenchParts, createDefaultWorkbenchState, type SceneWorkbenchRecord } from '@/domain/workbench/types'
import { MemoryProductionPlanStorage } from '@/services/production/production-plan-repository'
import { ProductionScheduler } from '@/services/production/production-scheduler'
import { applySplitsToRoot, readSavedSplits, useWorkbenchShellStore } from '@/stores/workbench-shell-store'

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

    it('migrates legacy treeWidth to foldersRailWidth and ignores removed sheetWidth/boardHeight splits', () => {
        const storage = new Map<string, string>([
            ['nai-blue-workbench-splits-v1', JSON.stringify({
                treeWidth: 310,
                sheetWidth: 500,
                boardHeight: 220,
                sideWidth: 420,
            })],
        ])
        const prevWindow = globalThis.window
        const prevDocument = globalThis.document
        const props = new Map<string, string>([
            ['--tree-set', '310px'],
            ['--board-set', '220px'],
        ])
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                localStorage: {
                    getItem: (key: string) => storage.get(key) ?? null,
                    setItem: (key: string, val: string) => storage.set(key, val),
                },
            },
        })
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: {
                documentElement: {
                    style: {
                        setProperty: (k: string, v: string) => props.set(k, v),
                        removeProperty: (k: string) => { props.delete(k) },
                    },
                },
            },
        })
        try {
            const splits = readSavedSplits()
            expect(splits).toEqual({
                sideWidth: 420,
                dockWidth: null,
                foldersRailWidth: 310,
            })
            applySplitsToRoot(splits)
            expect(props.has('--tree-set')).toBe(false)
            expect(props.has('--board-set')).toBe(false)
            expect(props.get('--side-set')).toBe('420px')
            expect(props.get('--folders-rail-set')).toBe('310px')
        } finally {
            Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow })
            Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
        }
    })

    it('stops for explicit confirmation when starting a paid batch with requireExplicitConfirmIfPaid', async () => {
        const state = createDefaultWorkbenchState('2026-12-24T00:00:00.000Z')
        const own = createDefaultWorkbenchParts()
        const scene: SceneWorkbenchRecord = {
            sceneId: 'scene-1',
            presetId: 'preset-default',
            flow: [{ kind: 'base' }, { kind: 'tag', text: 'sunlit window' }],
            ucFlow: [{ kind: 'globalUc' }],
            baseUnpacked: false,
            globalUcUnpacked: false,
            ucUnpacked: [],
            prompt: 'sunlit window',
            uc: '',
            characterIds: [],
            positions: {},
            own: {
                ...own,
                settings: { ...own.settings, model: 'nai-diffusion-4-5-full', steps: 23 },
                size: { width: 832, height: 1216 },
            },
            syncedDocumentRevision: 1,
            updatedAt: '2026-12-24T00:00:00.000Z',
        }
        const storage = new MemoryProductionPlanStorage({
            ...createEmptyProductionPlan('2026-12-24T00:00:00.000Z'),
            consent: {
                approvedAt: '2026-12-24T00:00:00.000Z',
                approvedImages: 1,
                approvedAnlas: 100,
                fingerprint: 'prior-consent',
            },
        })
        const scheduler = new ProductionScheduler({
            storage,
            contextProvider: {
                getLiveContext: () => ({
                    state,
                    scenes: { 'scene-1': scene },
                    sceneMeta: [{ id: 'scene-1', name: '창가', folderId: 'folder-main', presetId: 'preset-default' }],
                    presets: [],
                    characters: [],
                    folders: [{
                        id: 'folder-main',
                        displayName: '기본 출력',
                        pathSegment: '',
                        parentId: null,
                        rootDirectory: 'E:/MockOut',
                        useAbsolutePath: true,
                        commonPrompt: '',
                        autoUpload: false,
                        r2ProfilePolicy: { mode: 'inherit' },
                        r2BucketPolicy: { mode: 'inherit' },
                        r2PrefixPolicy: { mode: 'inherit' },
                    }],
                    defaultOutputRoot: 'E:/MockOut',
                    activeCredentialsAreOpus: false,
                    v5OpusAllowanceAvailable: false,
                }),
            },
            executor: {
                dispatchSlot: async () => { throw new Error('must not dispatch before explicit paid confirmation') },
                inspectQueueJob: async () => ({ state: 'missing' }),
                awaitActiveQueueJob: async () => { throw new Error('not expected') },
                resumeSpooledBatch: async () => { throw new Error('not expected') },
            },
            sleep: async () => undefined,
        })
        await scheduler.hydrateAndReconcile()
        scheduler.togglePairs(['scene-1'], null)

        const result = await scheduler.start({ requireExplicitConfirmIfPaid: true })
        expect(result).toEqual({ started: false, needsConsent: true })
        expect(scheduler.getSnapshot().pendingConsent).not.toBeNull()
    })

    it('hides bottom tray run CTA only when the left dock floating run button is actually visible', () => {
        expect(shouldHideTrayRunCta({ onImages: true, dockMode: 'multi', dockDrilldown: null, compact: false, mobileDockOpen: false })).toBe(true)
        expect(shouldHideTrayRunCta({ onImages: true, dockMode: 'multi', dockDrilldown: null, compact: true, mobileDockOpen: true })).toBe(true)
        // H1 guard: closed mobile dock hides floating button, so tray CTA must stay visible.
        expect(shouldHideTrayRunCta({ onImages: true, dockMode: 'multi', dockDrilldown: null, compact: true, mobileDockOpen: false })).toBe(false)
        // Drilldown, single mode, and non-Images tabs keep tray CTA visible.
        expect(shouldHideTrayRunCta({ onImages: true, dockMode: 'multi', dockDrilldown: { kind: 'scene', sceneId: 's1' }, compact: false, mobileDockOpen: false })).toBe(false)
        expect(shouldHideTrayRunCta({ onImages: true, dockMode: 'single', dockDrilldown: null, compact: false, mobileDockOpen: false })).toBe(false)
        expect(shouldHideTrayRunCta({ onImages: false, dockMode: 'multi', dockDrilldown: null, compact: false, mobileDockOpen: false })).toBe(false)
    })
})