/**
 * Editing a preset or character name: every keystroke has to be in memory before React renders again, or the
 * controlled field falls back to its old value and a Korean composition breaks into "ㅈ자작작ㅈ조조".
 */
import 'fake-indexeddb/auto'
import { createElement, type ComponentProps, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const probe = vi.hoisted(() => ({
    mode: 'real' as 'real' | 'mock',
    inputs: [] as Record<string, unknown>[],
    toast: vi.fn(),
}))

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/lib/toast', async importOriginal => ({ ...await importOriginal<object>(), toast: probe.toast }))
vi.mock('@/composition-root/workbench-backend-provider', () => ({ useWorkbenchBackend: () => ({ mode: probe.mode }) }))
// Static markup drops event handlers; recording the props of rendered inputs lets a test fire the real ones.
vi.mock('react/jsx-dev-runtime', async importOriginal => {
    const original = await importOriginal<{ jsxDEV: (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => unknown }>()
    return {
        ...original,
        jsxDEV: (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
            if (type === 'input') probe.inputs.push(props)
            return original.jsxDEV(type, props, ...rest)
        },
    }
})

import { PromptFlowEditor } from '@/components/images/PromptFlowEditor'
import { CharacterEditorPanel } from '@/components/library-workbench/CharacterEditorPanel'
import { LibraryListBlock } from '@/components/library-workbench/LibraryListBlock'
import { PresetEditorPanel } from '@/components/library-workbench/PresetEditorPanel'
import { workbenchToCharacterPreset } from '@/domain/workbench/character-adapter'
import {
    createDefaultWorkbenchParts,
    createDefaultWorkbenchState,
    type PromptPresetRecord,
    type SceneWorkbenchRecord,
    type WorkbenchCharacterRecord,
} from '@/domain/workbench/types'
import { useLibraryWorkbenchRuntime } from '@/hooks/useLibraryWorkbenchRuntime'
import {
    ensureMockWorkbenchLoaded,
    getMockWorkbenchSnapshot,
    resetMockWorkbenchForTest,
} from '@/services/workbench/mock-workbench-store'
import { useCharacterPromptStore, type CharacterPreset } from '@/stores/character-prompt-store'
import { useWorkbenchDataStore } from '@/stores/workbench-data-store'

const NOW = '2026-12-20T00:00:00.000Z'

const makePreset = (patch: Partial<PromptPresetRecord> = {}): PromptPresetRecord => ({
    id: 'p1', folder: '그림체', name: '새 프리셋', prompt: '', uc: 'lowres', createdAt: NOW, updatedAt: NOW, ...patch,
})
const makeCharacter = (patch: Partial<WorkbenchCharacterRecord> = {}): WorkbenchCharacterRecord => ({
    id: 'c1', folder: '주연', name: '소라', prompt: '1girl', uc: '',
    flow: [{ kind: 'preset', presetId: 'p1' }, { kind: 'tag', text: '1girl' }],
    ucFlow: [{ kind: 'preset', presetId: 'p1' }],
    ucUnpacked: [], cover: '', precise: false, preciseStrength: 1, refImages: [], createdAt: NOW, updatedAt: NOW, ...patch,
})
const makeScene = (): SceneWorkbenchRecord => ({
    sceneId: 's1', presetId: 'default',
    flow: [{ kind: 'base' }, { kind: 'preset', presetId: 'p1' }],
    ucFlow: [{ kind: 'globalUc' }, { kind: 'preset', presetId: 'p1' }],
    baseUnpacked: false, globalUcUnpacked: false, ucUnpacked: [],
    prompt: '', uc: '', characterIds: [], positions: {}, own: createDefaultWorkbenchParts(),
    syncedDocumentRevision: 0, updatedAt: NOW,
})

type Runtime = ReturnType<typeof useLibraryWorkbenchRuntime>

/** Renders the hook once and never again, so its callbacks keep the oldest closure a render can leave behind. */
function renderRuntime(kind: 'preset' | 'character'): Runtime {
    let runtime: Runtime | null = null
    function Host() {
        runtime = useLibraryWorkbenchRuntime(kind)
        return null
    }
    renderToStaticMarkup(createElement(Host))
    return runtime as unknown as Runtime
}

const data = () => useWorkbenchDataStore.getState()
const storedPreset = (id = 'p1') => data().presets.find(p => p.id === id)!
const storedCharacter = (id = 'c1') => useCharacterPromptStore.getState().presets.find(c => c.id === id)!
const hasPresetUc = (flow: readonly { readonly kind: string }[] | undefined) => Boolean(flow?.some(entry => entry.kind === 'preset'))
/** Waits for queued writes without writing anything itself. */
const flushWrites = () => data().updateAtomic(() => ({}))

async function reloadFromDisk(): Promise<void> {
    await flushWrites()
    data().resetInMemory()
    expect(data().presets).toEqual([])
    await data().hydrate()
}

beforeEach(async () => {
    probe.mode = 'real'
    probe.inputs.length = 0
    probe.toast.mockReset()
    data().resetInMemory()
    await data().hydrate()
    await data().replaceAll({
        state: createDefaultWorkbenchState(NOW),
        scenes: { s1: makeScene() },
        presets: [makePreset(), makePreset({ id: 'p2', name: '다른 프리셋' })],
    })
    useCharacterPromptStore.setState({ presets: [workbenchToCharacterPreset<CharacterPreset>(makeCharacter())] })
})

describe('typing a preset name (real mode)', () => {
    it('has every composition step in memory before the write finishes', async () => {
        const runtime = renderRuntime('preset')
        const writes = vi.spyOn(IDBObjectStore.prototype, 'put')
        for (const name of ['ㅈ', '자', '작', '작ㅈ', '작조']) {
            runtime.patchPreset('p1', { name })
            expect(storedPreset().name).toBe(name)
        }
        expect(writes, 'memory changed before any write began').not.toHaveBeenCalled()
        await reloadFromDisk()
        expect(writes).toHaveBeenCalled()
        expect(storedPreset().name).toBe('작조')
        expect(storedPreset('p2').name).toBe('다른 프리셋')
        expect(probe.toast).not.toHaveBeenCalled()
    })

    it('can be cleared completely, then typed or pasted again', async () => {
        const runtime = renderRuntime('preset')
        for (const name of ['새', '', 'ㅈ', '작조', '', '작조']) {
            runtime.patchPreset('p1', { name })
            expect(storedPreset().name).toBe(name)
        }
        runtime.patchPreset('p1', { name: '' })
        await reloadFromDisk()
        expect(storedPreset().name).toBe('')
    })

    it('keeps the space between two words while the second one is being typed', () => {
        const runtime = renderRuntime('preset')
        for (const name of ['작화', '작화 ', '작화 ㅈ', '작화 조명']) {
            runtime.patchPreset('p1', { name })
            expect(storedPreset().name).toBe(name)
        }
    })

    it('never reverts another field when name, prompt and UC change in quick succession', async () => {
        const runtime = renderRuntime('preset')
        runtime.patchPreset('p1', { name: '작조' })
        runtime.patchPreset('p1', { prompt: 'soft light' })
        runtime.patchPreset('p1', { uc: 'blurry' })
        runtime.patchPreset('p1', { folder: '조명' })
        runtime.patchPreset('p1', { name: '작조 2' })
        const expected = { name: '작조 2', prompt: 'soft light', uc: 'blurry', folder: '조명' }
        expect(storedPreset()).toMatchObject(expected)
        await reloadFromDisk()
        expect(storedPreset()).toMatchObject(expected)
    })

    it('syncs UC links of scenes and characters and leaves their other fields alone', async () => {
        const runtime = renderRuntime('preset')
        useCharacterPromptStore.setState(prev => ({ presets: prev.presets.map(c => ({ ...c, groupId: 'g1', name: '방금 바꾼 이름' })) }))
        runtime.patchPreset('p1', { uc: '' })
        expect(hasPresetUc(data().scenes.s1.ucFlow)).toBe(false)
        await flushWrites()
        expect(hasPresetUc(storedCharacter().ucFlow)).toBe(false)
        expect(storedCharacter()).toMatchObject({ groupId: 'g1', name: '방금 바꾼 이름' })
        runtime.patchPreset('p1', { uc: 'blurry' })
        expect(hasPresetUc(data().scenes.s1.ucFlow)).toBe(true)
        await reloadFromDisk()
        expect(hasPresetUc(storedCharacter().ucFlow)).toBe(true)
        expect(hasPresetUc(data().scenes.s1.ucFlow)).toBe(true)
    })

    it('says so when the change cannot be saved', async () => {
        const runtime = renderRuntime('preset')
        data().resetInMemory()
        runtime.patchPreset('p1', { name: '작조' })
        await vi.waitFor(() => expect(probe.toast).toHaveBeenCalledWith(
            expect.objectContaining({ title: '변경 사항을 저장하지 못했어요', variant: 'destructive' }),
        ))
    })
})

describe('other edits that used to write a stale snapshot', () => {
    it('forks a preset on top of the latest names and reports only a fork that happened', async () => {
        const runtime = renderRuntime('character')
        await data().updateAtomic(cur => ({ presets: cur.presets.map(p => (p.id === 'p2' ? { ...p, name: '작조' } : p)) }))
        runtime.patchCharacter('c1', { name: '하루' })
        const next = { folder: '그림체', prompt: 'x', uc: '' }

        runtime.forkCharPreset('no-such-character', 'p1', { ...next, name: '실패' })
        await flushWrites()
        expect(data().presets).toHaveLength(2)
        expect(probe.toast).not.toHaveBeenCalled()

        runtime.forkCharPreset('c1', 'p1', { ...next, name: '사본' })
        const created = data().presets.find(p => p.name === '사본')!
        expect(storedPreset('p2').name).toBe('작조')
        await reloadFromDisk()
        expect(storedCharacter().name).toBe('하루')
        expect(storedCharacter().flow).toContainEqual({ kind: 'preset', presetId: created.id })
        expect(data().presets.map(p => p.name).sort()).toEqual(['사본', '새 프리셋', '작조'])
        expect(probe.toast).toHaveBeenCalledTimes(1)
    })

    it('does not update character links when the preset IndexedDB write fails', async () => {
        const runtime = renderRuntime('character')
        const putSpy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
            throw new DOMException('Quota exceeded', 'QuotaExceededError')
        })
        runtime.forkCharPreset('c1', 'p1', { folder: '그림체', name: '실패 사본', prompt: 'x', uc: '' })
        await vi.waitFor(() => expect(probe.toast).toHaveBeenCalledWith(
            expect.objectContaining({ title: '변경 사항을 저장하지 못했어요', variant: 'destructive' }),
        ))
        putSpy.mockRestore()
        expect(storedCharacter().flow).toContainEqual({ kind: 'preset', presetId: 'p1' })
        expect(storedCharacter().flow.some(entry => entry.kind === 'preset' && entry.presetId !== 'p1')).toBe(false)
    })

    it('merges rapid character patches', () => {
        const runtime = renderRuntime('character')
        for (const name of ['하', '하 ', '하 ㄹ', '']) {
            runtime.patchCharacter('c1', { name })
            expect(storedCharacter().name).toBe(name)
        }
        runtime.patchCharacter('c1', { name: '하루' })
        runtime.patchCharacter('c1', { folder: '조연' })
        runtime.patchCharacter('c1', { precise: true })
        expect(storedCharacter()).toMatchObject({ name: '하루', folder: '조연', precise: true, prompt: '1girl' })
    })

    it('behaves the same in mock mode', async () => {
        resetMockWorkbenchForTest()
        const seed = await ensureMockWorkbenchLoaded()
        const [preset] = seed.presets
        const [character] = seed.characters
        probe.mode = 'mock'
        const runtime = renderRuntime('preset')
        runtime.patchPreset(preset.id, { name: '' })
        runtime.patchPreset(preset.id, { prompt: 'soft light' })
        runtime.patchPreset(preset.id, { name: '작화 ' })
        expect(getMockWorkbenchSnapshot()!.presets[0]).toMatchObject({ name: '작화 ', prompt: 'soft light' })
        runtime.patchCharacter(character.id, { name: '하루' })
        runtime.patchCharacter(character.id, { precise: true })
        expect(getMockWorkbenchSnapshot()!.characters[0]).toMatchObject({ name: '하루', precise: true })
        runtime.forkCharPreset(character.id, preset.id, { folder: '그림체', name: '사본', prompt: '', uc: '' })
        expect(getMockWorkbenchSnapshot()!.presets.map(p => p.name)).toEqual(expect.arrayContaining(['작화 ', '사본']))
        expect(getMockWorkbenchSnapshot()!.characters[0].name).toBe('하루')
        expect(probe.toast).toHaveBeenCalledTimes(1)
        resetMockWorkbenchForTest()
    })
})

const noop = () => undefined
const usedIn = { scenes: [], characters: [] }

function presetPanel(name: string, onPatch: (id: string, patch: object) => void = noop): ReactElement {
    return createElement(PresetEditorPanel, {
        state: createDefaultWorkbenchState(NOW), preset: makePreset({ name }), folderNames: ['그림체'], usedIn, activeStep: 1,
        onStepChange: noop, onPatchPreset: onPatch, onDuplicate: noop, onDelete: noop, onOpenScene: noop, onOpenCharacter: noop,
    })
}

function characterPanel(name: string, onPatch: (id: string, patch: object) => void = noop, presetName = '수채화'): ReactElement {
    return createElement(CharacterEditorPanel, {
        state: createDefaultWorkbenchState(NOW), character: makeCharacter({ name }), presets: [makePreset({ name: presetName })],
        folderNames: ['주연'], usedIn, activeStep: 1,
        usedInPreset: () => ({ sceneCount: 0, charCount: 0 }),
        testCost: null, testImages: [], testThumbMap: {},
        testLive: { runningCharacterId: null, progress: 0, previewDataUrl: null },
        onPatchCharacter: onPatch, onDuplicate: noop, onDelete: noop,
    } as unknown as ComponentProps<typeof CharacterEditorPanel>)
}

describe('name fields', () => {
    const panels = [
        { label: '프리셋 이름', id: 'p1', render: presetPanel },
        { label: '캐릭터 이름', id: 'c1', render: characterPanel },
    ]

    it.each(panels)('$label trims only when the field loses focus', ({ label, id, render }) => {
        const leaveWith = (name: string) => {
            const onPatch = vi.fn()
            probe.inputs.length = 0
            const html = renderToStaticMarkup(render(name, onPatch))
            expect(html).toMatch(new RegExp(`<input[^>]*aria-label="${label}"[^>]*spellCheck="false"`, 'i'))
            const input = probe.inputs.find(props => props['aria-label'] === label)!
            ;(input.onBlur as () => void)()
            return onPatch.mock.calls
        }
        expect(leaveWith('  작화 조명  ')).toEqual([[id, { name: '작화 조명' }]])
        expect(leaveWith('   ')).toEqual([[id, { name: '' }]])
        expect(leaveWith('')).toEqual([])
        expect(leaveWith('작화 조명')).toEqual([])
    })
})

describe('items without a name', () => {
    it.each(['', '   '])('are called (이름 없음) in the list and on cards (name %j)', name => {
        const render = (viewMode: 'list' | 'card', cover?: string) => renderToStaticMarkup(createElement(LibraryListBlock, {
            kind: 'character', pageId: 'characters', activeFolder: 'ALL',
            items: [{ id: 'c1', name, folder: '주연', summary: '', usedCount: 0, cover }],
            activeItemId: 'c1', viewMode, searchQuery: '', page: 1, selectedIds: new Set<string>(),
            onSelectItem: noop, onOpenEditor: noop, onViewModeChange: noop, onSearchChange: noop, onPageChange: noop,
            onSelectedIdsChange: noop, onNewItem: noop, onMoveItems: noop, onDuplicateItems: noop, onTrashItems: noop,
            onImportJsonFile: noop, onExportJson: noop,
        }))
        const list = render('list')
        expect(list).toContain('<span class="truncate">(이름 없음)</span>')
        expect(list).toContain('aria-label="(이름 없음) 선택"')
        const card = render('card', 'data:image/png;base64,AA==')
        expect(card).toContain('<span class="nb-lib-card-name">(이름 없음)</span>')
        expect(card).toContain('aria-label="(이름 없음) 선택"')
        expect(card).toContain('alt="(이름 없음)"')
    })

    it.each(['', '   '])('are called (이름 없음) on prompt chips (name %j)', name => {
        const html = renderToStaticMarkup(createElement(PromptFlowEditor, {
            id: 'x', title: '프롬프트', channel: 'prompt', globalText: '',
            entries: [{ kind: 'preset', presetId: 'p1' }], presets: [makePreset({ name })],
            usedInPreset: () => ({ sceneCount: 0, charCount: 0 }),
            onSetSlot: noop, onMoveItem: noop, onDropItem: noop, onToggleBreak: noop, onLinkPreset: noop, onUnlinkPreset: noop,
            onForkPreset: noop, onOverwritePreset: noop, onUnpackPreset: noop, onSaveGlobal: noop, onUnpackGlobal: noop,
        }))
        expect(html).toContain('<span class="nb-fp-chip-name">(이름 없음)</span>')
        expect(html).toContain('aria-label="(이름 없음) 연결 끊기"')
    })

    it('get a readable name when duplicated', async () => {
        resetMockWorkbenchForTest()
        const seed = await ensureMockWorkbenchLoaded()
        probe.mode = 'mock'
        const [preset] = seed.presets
        const [character] = seed.characters
        renderRuntime('preset').patchPreset(preset.id, { name: ' ' })
        renderRuntime('character').patchCharacter(character.id, { name: '' })
        await renderRuntime('preset').duplicateItems([preset.id])
        await renderRuntime('character').duplicateItems([character.id])
        expect(getMockWorkbenchSnapshot()!.presets[0].name).toBe('(이름 없음) 복사본')
        expect(getMockWorkbenchSnapshot()!.characters[0].name).toBe('(이름 없음) 복사본')
        resetMockWorkbenchForTest()
    })
})
