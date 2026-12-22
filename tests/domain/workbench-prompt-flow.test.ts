import { describe, expect, it } from 'vitest'
import {
    assembleCharacterPrompts,
    assembleScenePrompts,
    capturePresetLinkFromOwner,
    coordsToGridCell,
    dropFlowItemInOwner,
    getFlowSlots,
    getVisibleFlowItems,
    gridCellToCoords,
    linkPresetInOwner,
    moveFlowItemInOwner,
    parsePromptToFlow,
    removeGlobalFromOwner,
    resolveEffectiveSceneParts,
    restoreGlobalToOwner,
    restorePresetLinkToOwner,
    restorePresetUcInOwner,
    serializeOwnFlow,
    setFlowSlotInOwner,
    swapPresetInOwner,
    toggleFlowBreakInOwner,
    unlinkPresetInOwner,
    unpackGlobalInScene,
    unpackPresetInOwner,
    unpackUcPresetInScene,
    type FlowContext,
} from '@/domain/workbench/prompt-flow'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
} from '@/domain/workbench/types'

const PRESET_WATER: PromptPresetRecord = {
    id: 'p-water',
    folder: '그림체',
    name: '수채화',
    prompt: 'watercolor, soft edges',
    uc: '',
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
}

const PRESET_CEL: PromptPresetRecord = {
    id: 'p-cel',
    folder: '그림체',
    name: '셀화',
    prompt: 'anime coloring, cel shading',
    uc: '3d, realistic',
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
}

const PRESET_FORK: PromptPresetRecord = {
    id: 'p-cel-fork',
    folder: '그림체',
    name: '부드러운 셀화',
    prompt: 'soft anime coloring',
    uc: '3d',
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z',
}

function makeContext(): FlowContext {
    return {
        base: 'masterpiece, very aesthetic',
        uc: 'lowres, bad hands',
        presetById: {
            [PRESET_WATER.id]: PRESET_WATER,
            [PRESET_CEL.id]: PRESET_CEL,
            [PRESET_FORK.id]: PRESET_FORK,
        },
    }
}

function makeScene(overrides?: Partial<SceneWorkbenchRecord>): SceneWorkbenchRecord {
    return {
        sceneId: 'scene-1',
        presetId: 'default',
        flow: [
            { kind: 'base' },
            { kind: 'preset', presetId: 'p-cel' },
            { kind: 'tag', text: 'cafe interior' },
            { kind: 'tag', text: 'warm light' },
        ],
        ucFlow: [
            { kind: 'globalUc' },
            { kind: 'preset', presetId: 'p-cel' },
            { kind: 'tag', text: 'blurry' },
        ],
        baseUnpacked: false,
        globalUcUnpacked: false,
        ucUnpacked: [],
        prompt: 'cafe interior, warm light',
        uc: 'blurry',
        characterIds: ['c-1'],
        positions: { 'c-1': 'B3' },
        own: createDefaultWorkbenchParts({
            settings: {
                model: 'nai-diffusion-4-5-full',
                quality: 'standard',
                ucPreset: 'none',
            },
        }),
        syncedDocumentRevision: 1,
        updatedAt: '2026-12-03T00:00:00.000Z',
        ...overrides,
    }
}

describe('domain/workbench/prompt-flow', () => {
    it('parses and serializes comma tags and explicit line breaks cleanly', () => {
        const flow = parsePromptToFlow('1girl, solo,\n cafe, warm light')
        expect(flow).toEqual([
            { kind: 'tag', text: '1girl' },
            { kind: 'tag', text: 'solo' },
            { kind: 'break' },
            { kind: 'tag', text: 'cafe' },
            { kind: 'tag', text: 'warm light' },
        ])
        expect(serializeOwnFlow(flow)).toBe('1girl, solo\ncafe, warm light')
    })

    it('assembles scene prompt and UC with movable base, globalUc, presets, quality, UC preset, and extra', () => {
        const ctx = makeContext()
        const state = {
            ...createDefaultWorkbenchState('2026-12-03T00:00:00.000Z'),
            base: ctx.base,
            uc: ctx.uc,
            pins: [] as const,
        }
        let scene = makeScene()
        // Move `base` chip from index 0 to index 2 (after `p-cel` and `cafe interior`).
        const moved = moveFlowItemInOwner(scene, 'prompt', 0, 2, ctx)
        scene = moved.owner
        expect(moved.index).toBe(2)

        const assembled = assembleScenePrompts({
            state,
            scene,
            presetById: ctx.presetById,
            extraPrompt: 'photo booth',
        })
        expect(assembled.prompt).toBe(
            'anime coloring, cel shading, cafe interior, masterpiece, very aesthetic, warm light, location, very aesthetic, masterpiece, no text, photo booth',
        )
        expect(assembled.uc).toBe('lowres, bad hands, 3d, realistic, blurry')
    })

    it('supports UC-only preset unpack without breaking positive prompt link, and respects ucUnpacked', () => {
        const ctx = makeContext()
        const scene = makeScene()

        const { owner: afterUnpack, unpacked } = unpackPresetInOwner(scene, 'p-cel', 'uc', ctx, '3d, cgi')
        expect(unpacked).toBe(true)
        // Positive prompt still links p-cel
        expect(afterUnpack.flow.some(e => e.kind === 'preset' && e.presetId === 'p-cel')).toBe(true)
        // UC flow replaced p-cel chip with unpacked tags and recorded ucUnpacked
        expect(afterUnpack.ucFlow.some(e => e.kind === 'preset' && e.presetId === 'p-cel')).toBe(false)
        expect(afterUnpack.ucUnpacked).toEqual(['p-cel'])
        expect(afterUnpack.uc).toBe('3d, cgi, blurry')

        // Linking another preset does NOT re-inject p-cel into ucFlow
        const { owner: afterLink } = linkPresetInOwner(afterUnpack, 'p-water', ctx)
        expect(afterLink.ucFlow.some(e => e.kind === 'preset' && e.presetId === 'p-cel')).toBe(false)

        // Unlinking and re-linking p-cel clears ucUnpacked and restores p-cel UC chip
        const { owner: unlinked } = unlinkPresetInOwner(afterLink, 'p-cel', ctx)
        expect(unlinked.ucUnpacked).toEqual([])
        const { owner: relinked } = linkPresetInOwner(unlinked, 'p-cel', ctx)
        expect(relinked.ucFlow.some(e => e.kind === 'preset' && e.presetId === 'p-cel')).toBe(true)
    })

    it('supports forkPreset swap, unpackGlobal, unpackUcPreset, slot editing, and line-break toggling', () => {
        const ctx = makeContext()
        const scene = makeScene()

        // Fork swap keeps exact slot position; unlinked preset is a no-op; ucUnpacked carries over
        expect(swapPresetInOwner(scene, 'p-missing', 'p-cel-fork', ctx)).toBe(scene)
        const { owner: ucUnpackedScene } = unpackPresetInOwner(scene, 'p-cel', 'uc', ctx, '3d')
        const swappedAfterUnpack = swapPresetInOwner(ucUnpackedScene, 'p-cel', 'p-cel-fork', ctx)
        expect(swappedAfterUnpack.ucUnpacked).toContain('p-cel-fork')
        expect(swappedAfterUnpack.ucFlow.some(e => e.kind === 'preset' && e.presetId === 'p-cel-fork')).toBe(false)

        const swapped = swapPresetInOwner(scene, 'p-cel', 'p-cel-fork', ctx)
        expect(swapped.flow[1]).toEqual({ kind: 'preset', presetId: 'p-cel-fork' })
        expect(swapped.ucFlow[1]).toEqual({ kind: 'preset', presetId: 'p-cel-fork' })

        // Unpack global base into scene
        const { scene: unpackedBase, unpacked } = unpackGlobalInScene(swapped, 'prompt', ctx, 'custom base')
        expect(unpacked).toBe(true)
        expect(unpackedBase.baseUnpacked).toBe(true)
        expect(unpackedBase.flow.some(e => e.kind === 'base')).toBe(false)
        expect(unpackedBase.flow[0]).toEqual({ kind: 'tag', text: 'custom base' })

        // Unpack built-in UC preset into scene ucFlow and clear ucPreset to 'none'
        const { scene: unpackedUcp, unpacked: ucpOk } = unpackUcPresetInScene(
            unpackedBase,
            'nai-diffusion-5-full',
            'light',
        )
        expect(ucpOk).toBe(true)
        expect(unpackedUcp.uc).toContain('lowres, bad hands, bad anatomy')
        expect(unpackedUcp.own.settings.ucPreset).toBe('none')

        // Slot editing updates only target slot between chips
        const slots = getFlowSlots(scene, 'prompt', ctx)
        expect(slots.some(b => b.kind === 'base')).toBe(true)
        const edited = setFlowSlotInOwner(scene, 'prompt', 2, 'night sky, stars', ctx)
        expect(edited.prompt).toBe('night sky, stars')
        expect(edited.flow[0]).toEqual({ kind: 'base' })
        expect(edited.flow[1]).toEqual({ kind: 'preset', presetId: 'p-cel' })

        // Break toggle insert & remove
        const inserted = toggleFlowBreakInOwner(edited, 'prompt', 1, ctx)
        expect(getVisibleFlowItems(inserted.owner, 'prompt', ctx)[inserted.index].kind).toBe('break')
        const removed = dropFlowItemInOwner(inserted.owner, 'prompt', inserted.index, ctx)
        expect(removed.dropped).toBe(true)
        expect(removed.owner.flow.some(e => e.kind === 'break')).toBe(false)
    })

    it('takes the shared base and global UC out of one scene and puts them back without touching own text', () => {
        const ctx = makeContext()
        for (const channel of ['prompt', 'uc'] as const) {
            const scene = makeScene()
            const { owner: without, dropped } = dropFlowItemInOwner(scene, channel, 0, ctx)
            expect(dropped).toBe(true)
            const kinds = getVisibleFlowItems(without, channel, ctx).map(item => item.kind)
            expect(kinds).not.toContain(channel === 'uc' ? 'globalUc' : 'base')
            expect([without.prompt, without.uc]).toEqual([scene.prompt, scene.uc])
            expect(channel === 'uc' ? without.globalUcUnpacked : without.baseUnpacked).toBe(true)

            const back = restoreGlobalToOwner(without, channel)
            expect(getVisibleFlowItems(back, channel, ctx)).toEqual(getVisibleFlowItems(scene, channel, ctx))
            expect(channel === 'uc' ? back.globalUcUnpacked : back.baseUnpacked).toBe(false)
            expect(restoreGlobalToOwner(back, channel)).toBe(back)
        }
    })

    it('undoes a removed base into its old place', () => {
        const scene = makeScene({ flow: [{ kind: 'tag', text: 'first' }, { kind: 'base' }, { kind: 'tag', text: 'last' }] })
        const removed = removeGlobalFromOwner(scene, 'prompt')
        expect(removed.flowIndex).toBe(1)
        expect(restoreGlobalToOwner(removed.owner, 'prompt', removed.flowIndex).flow).toEqual(scene.flow)
    })

    it('takes a preset out of UC only and brings its UC back', () => {
        const ctx = makeContext()
        const { owner: without } = dropFlowItemInOwner(makeScene(), 'uc', 1, ctx)
        expect(without.ucFlow.some(entry => entry.kind === 'preset')).toBe(false)
        expect(without.flow).toContainEqual({ kind: 'preset', presetId: 'p-cel' })

        const back = restorePresetUcInOwner(without, 'p-cel', ctx)
        expect(back.ucFlow).toContainEqual({ kind: 'preset', presetId: 'p-cel' })
        expect(back.ucUnpacked).toEqual([])
        expect(restorePresetUcInOwner(back, 'p-water', ctx)).toBe(back)
    })

    it('drops the chip the user sees when an empty base is hidden', () => {
        const ctx = { ...makeContext(), base: '' }
        const { owner } = dropFlowItemInOwner(makeScene(), 'prompt', 0, ctx)
        expect(owner.flow.some(entry => entry.kind === 'preset')).toBe(false)
        expect(owner.flow.some(entry => entry.kind === 'base')).toBe(true)
    })

    it('restores deleted presets to their exact flow/ucFlow slot from trash links', () => {
        const ctx = makeContext()
        const scene = makeScene()
        const link = capturePresetLinkFromOwner('scene', scene.sceneId, scene, 'p-cel')
        expect(link).toEqual({
            ownerKind: 'scene',
            ownerId: 'scene-1',
            flowIndex: 1,
            ucFlowIndex: 1,
        })

        const { owner: removed } = unlinkPresetInOwner(scene, 'p-cel', ctx)
        expect(removed.flow.some(e => e.kind === 'preset' && e.presetId === 'p-cel')).toBe(false)

        const restored = restorePresetLinkToOwner(removed, 'p-cel', link!, ctx)
        expect(restored.flow[1]).toEqual({ kind: 'preset', presetId: 'p-cel' })
        expect(restored.ucFlow[1]).toEqual({ kind: 'preset', presetId: 'p-cel' })
    })

    it('assembles character prompts with linked presets in flow order', () => {
        const ctx = makeContext()
        const character: WorkbenchCharacterRecord = {
            id: 'c-1',
            folder: '주인공',
            name: '은발 소녀',
            prompt: 'girl, silver hair',
            uc: 'hat',
            flow: [
                { kind: 'preset', presetId: 'p-cel' },
                { kind: 'tag', text: 'girl' },
                { kind: 'tag', text: 'silver hair' },
            ],
            ucFlow: [
                { kind: 'preset', presetId: 'p-cel' },
                { kind: 'tag', text: 'hat' },
            ],
            ucUnpacked: [],
            cover: '',
            precise: false,
            preciseStrength: 0.6,
            refImages: [],
            createdAt: '2026-12-03T00:00:00.000Z',
            updatedAt: '2026-12-03T00:00:00.000Z',
        }
        const out = assembleCharacterPrompts({ character, presetById: ctx.presetById })
        expect(out.prompt).toBe('anime coloring, cel shading, girl, silver hair')
        expect(out.uc).toBe('3d, realistic, hat')
    })

    it('resolves shared vs own parts via pins and converts 5x5 grid cells <-> coordinates', () => {
        const state = createDefaultWorkbenchState('2026-12-03T00:00:00.000Z')
        const scene = makeScene({
            own: createDefaultWorkbenchParts({
                settings: { steps: 28 },
                size: { width: 1216, height: 832 },
            }),
        })
        // Default pins: ['settings', 'refs'] => settings from shared (23), size from own (1216x832)
        const eff = resolveEffectiveSceneParts(state, scene)
        expect(eff.settings.steps).toBe(23)
        expect(eff.size).toEqual({ width: 1216, height: 832 })

        expect(gridCellToCoords('A1')).toEqual({ x: 0.1, y: 0.1 })
        expect(gridCellToCoords('C3')).toEqual({ x: 0.5, y: 0.5 })
        expect(gridCellToCoords('E5')).toEqual({ x: 0.9, y: 0.9 })
        expect(gridCellToCoords({ x: 0.27, y: 0.73 })).toEqual({ x: 0.27, y: 0.73 })
        expect(coordsToGridCell({ x: 0.1, y: 0.1 })).toBe('A1')
        expect(coordsToGridCell({ x: 0.5, y: 0.5 })).toBe('C3')
        expect(coordsToGridCell({ x: 0.9, y: 0.9 })).toBe('E5')
    })
})
