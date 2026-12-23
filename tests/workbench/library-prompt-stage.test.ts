/**
 * Prompt box of the library editor panels: what opens it, how it is announced, and the layout rules that
 * keep the panel from scrolling. Browser-only behaviour (focus, IME, measured geometry) is not covered here.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({ t: (key: string) => key }),
}))

import { CharacterEditorPanel } from '@/components/library-workbench/CharacterEditorPanel'
import { PresetEditorPanel } from '@/components/library-workbench/PresetEditorPanel'
import { PromptStage } from '@/components/library-workbench/PromptStage'
import { SelectField } from '@/components/workbench/SelectField'
import { folderSelectOptions } from '@/domain/workbench/folder-tree'
import { createDefaultWorkbenchState, type PromptPresetRecord, type WorkbenchCharacterRecord } from '@/domain/workbench/types'
import { isPromptEditIntentKey } from '@/lib/workbench/prompt-stage'

const SRC = resolve(import.meta.dirname, '../../src')
const libraryCss = readFileSync(join(SRC, 'styles/library-workbench.css'), 'utf8').replace(/\r\n/g, '\n')

function ruleBody(css: string, selector: string): string {
    const start = css.indexOf(`\n${selector} {`)
    expect(start, `Missing CSS rule ${selector}`).toBeGreaterThanOrEqual(0)
    return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
}

const noop = () => undefined
const preset: PromptPresetRecord = {
    id: 'p1', folder: '그림체', name: '수채화', prompt: 'watercolor', uc: 'lowres', createdAt: '', updatedAt: '',
}
const character: WorkbenchCharacterRecord = {
    id: 'c1', folder: '주연', name: '소라', prompt: '1girl', uc: '',
    flow: [{ kind: 'tag', text: '1girl' }], ucFlow: [], ucUnpacked: [],
    cover: '', precise: true, preciseStrength: 1,
    refImages: [{ id: 'r1', name: 'ref.png', strength: 1, enabled: true, referenceType: 'character' }],
    createdAt: '', updatedAt: '',
}
const usedIn = { scenes: [], characters: [] }

function renderPreset(activeStep: 1 | 2 | 3): string {
    return renderToStaticMarkup(createElement(PresetEditorPanel, {
        state: createDefaultWorkbenchState(), preset, folderNames: ['미분류', '그림체'], usedIn, activeStep,
        onStepChange: noop, onPatchPreset: noop, onDuplicate: noop, onDelete: noop, onOpenScene: noop, onOpenCharacter: noop,
    }))
}

function renderCharacter(activeStep: 1 | 2 | 3, embedded = false): string {
    const props = {
        state: createDefaultWorkbenchState(), character, presets: [preset], folderNames: ['주연'], usedIn, activeStep, embedded,
        usedInPreset: () => ({ sceneCount: 0, charCount: 0 }),
        testCost: null, testImages: [], testThumbMap: {},
        testLive: { runningCharacterId: null, progress: 0, previewDataUrl: null },
        onDuplicate: noop, onDelete: noop,
    } as unknown as ComponentProps<typeof CharacterEditorPanel>
    return renderToStaticMarkup(createElement(CharacterEditorPanel, props))
}

describe('opening the prompt stage by keyboard', () => {
    const press = (key: string, patch: Partial<Parameters<typeof isPromptEditIntentKey>[0]> = {}) => (
        isPromptEditIntentKey({ key, ctrlKey: false, metaKey: false, altKey: false, ...patch })
    )

    it('opens for keys that change the text', () => {
        for (const key of ['a', 'ㅎ', ',', ' ', 'Enter', 'Backspace', 'Delete']) expect(press(key), key).toBe(true)
    })

    it('stays closed for moving, leaving, modifiers and function keys', () => {
        for (const key of [
            'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
            'F2', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock',
        ]) expect(press(key), key).toBe(false)
    })

    it('stays closed for copy, select all, step and zone shortcuts', () => {
        for (const key of ['c', 'a', 'Enter', 'Backspace']) {
            expect(press(key, { ctrlKey: true }), `Ctrl+${key}`).toBe(false)
            expect(press(key, { metaKey: true }), `Meta+${key}`).toBe(false)
        }
        for (const key of ['1', '2', '3', '4', '5', 'd', 'm', 'Enter']) expect(press(key, { altKey: true }), `Alt+${key}`).toBe(false)
    })

    it('leaves composing keys to the composition itself', () => {
        expect(press('Enter', { isComposing: true })).toBe(false)
        expect(press('a', { keyCode: 229 })).toBe(false)
    })
})

describe('library editor panels', () => {
    it('starts collapsed with a toggle and without dialog semantics or a scrim', () => {
        for (const html of [renderPreset(1), renderPreset(2), renderCharacter(1), renderCharacter(2)]) {
            expect(html).toContain('nb-prompt-stage')
            expect(html).toMatch(/<button[^>]*nb-prompt-toggle[^>]*aria-expanded="false"/)
            expect(html).toContain('크게 편집')
            expect(html).toContain('data-prompt-step="true"')
            expect(html).not.toMatch(/role="dialog"|nb-prompt-scrim|data-expanded/)
        }
    })

    it('never offers the overlay inside the edit sheet', () => {
        for (const step of [1, 2] as const) {
            const html = renderCharacter(step, true)
            expect(html).toContain('data-embed="true"')
            expect(html).toMatch(/nb-prompt-stage"[^>]*data-embedded="true"/)
            expect(html).not.toContain('nb-prompt-toggle')
        }
    })

    it('hands the toggle to its content only when the stage can expand', () => {
        const render = (embedded: boolean) => renderToStaticMarkup(createElement(PromptStage, {
            label: '프롬프트', resetKey: 'a', embedded, children: (toggle: unknown) => (toggle === null ? 'none' : 'toggle'),
        }))
        expect(render(false)).toContain('toggle')
        expect(render(true)).toContain('none')
    })

    it('puts name and folder on rows that share one label column', () => {
        for (const html of [renderPreset(1), renderCharacter(1)]) {
            expect(html.match(/nb-field nb-lib-inline-field/g)).toHaveLength(2)
            expect(html).toMatch(/<div class="nb-field nb-lib-inline-field"><span class="nb-field-label">폴더<\/span><button[^>]*role="combobox"/)
        }
        expect(ruleBody(libraryCss, '.nb-lib-inline-form')).toContain('--lib-inline-label-w: 76px')
        expect(ruleBody(libraryCss, '.nb-field.nb-lib-inline-field')).toContain('grid-template-columns: var(--lib-inline-label-w) minmax(0, 1fr)')
    })

    it('uses the shared select field instead of a native select', () => {
        const dir = join(SRC, 'components/library-workbench')
        for (const file of readdirSync(dir)) expect(readFileSync(join(dir, file), 'utf8'), file).not.toMatch(/<select\b/)
        expect(renderCharacter(3)).toMatch(/<button[^>]*aria-label="참조 타입"[^>]*data-size="compact"/)
    })
})

describe('SelectField', () => {
    it('marks only the compact size', () => {
        const render = (size?: 'default' | 'compact') => renderToStaticMarkup(createElement(SelectField<string>, {
            ariaLabel: '폴더', value: 'a', onChange: noop, options: [{ value: 'a', label: 'A' }], size,
        }))
        expect(render()).not.toContain('data-size')
        expect(render('default')).not.toContain('data-size')
        expect(render('compact')).toContain('data-size="compact"')
    })

    it('always lists the folder an item is in, and never an empty value', () => {
        expect(folderSelectOptions(['미분류', '주연'], '주연').map(option => option.value)).toEqual(['미분류', '주연'])
        expect(folderSelectOptions(['Main'], 'main').map(option => option.value)).toEqual(['main', 'Main'])
        expect(folderSelectOptions(['미분류'], '').map(option => option.value)).toEqual(['미분류'])
    })
})

describe('library editor layout contract', () => {
    it('gives the panel exactly the height that is left', () => {
        const root = ruleBody(libraryCss, '.nb-lib-editor-root')
        expect(root).toContain('flex: 1 1 0')
        expect(root).toContain('min-height: 0')
        const body = ruleBody(libraryCss, '.nb-lib-editor-body')
        expect(body).toContain('min-height: 0')
        expect(body).toContain('overflow-y: auto')
        expect(ruleBody(libraryCss, '.nb-lib-editor-foot')).toContain('flex: none')
    })

    it('keeps every ancestor of the fixed stage free of size containers', () => {
        expect(ruleBody(libraryCss, '.nb-lib-editor-root')).not.toMatch(/container/)
        expect(ruleBody(libraryCss, '.nb-lib-editor-body')).not.toMatch(/container/)
        expect(ruleBody(libraryCss, '.nb-lib-editor-body > .nb-prompt-slot')).not.toMatch(/container/)
        expect(libraryCss).toMatch(/\.nb-lib-editor-body:not\(\[data-prompt-step="true"\]\) \{\n\s*container-type: inline-size/)
    })

    it('stays at least 12px inside the window at every desktop width', () => {
        const stage = ruleBody(libraryCss, '.nb-prompt-stage[data-expanded="true"]')
        expect(stage).toContain('right: max(20px, env(safe-area-inset-right, 0px))')
        expect(stage).toContain('width: min(720px, max(50vw, 560px), calc(100vw - 32px))')
        for (const vw of [901, 1024, 1280, 1440, 1920, 3840]) {
            const width = Math.min(720, Math.max(vw / 2, 560), vw - 32)
            expect(vw - 20 - width, `left inset at ${vw}`).toBeGreaterThanOrEqual(12)
        }
    })

    it('fades only a collapsed box whose text continues, using the canvas color', () => {
        const fades = [...libraryCss.matchAll(/\n([^\n{}]*nb-lib-syntax-scroll[^\n{}]*::after) \{([^}]*)\}/g)]
        expect(fades).toHaveLength(1)
        const [, selector, body] = fades[0]
        expect(selector).toContain(':not([data-expanded="true"], [data-embedded="true"])')
        expect(selector).toContain('[data-overflow="true"]')
        expect(body).toContain('linear-gradient(to bottom, oklch(var(--canvas) / 0), oklch(var(--canvas)))')
        expect(body).toContain('pointer-events: none')
    })

    it('layers the scrim, the stage and the raised pane below menus and dialogs', () => {
        expect(ruleBody(libraryCss, '.nb-prompt-scrim')).toContain('z-index: 20')
        expect(ruleBody(libraryCss, '.nb-prompt-stage[data-expanded="true"]')).toContain('z-index: 21')
        expect(libraryCss).toMatch(/\.nb-pg-side:has\(\.nb-prompt-stage\[data-expanded="true"\]\) \{\n\s*z-index: 30;/)
    })
})
