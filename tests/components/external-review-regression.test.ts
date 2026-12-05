import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import en from '../../src/i18n/locales/en.json'
import ja from '../../src/i18n/locales/ja.json'
import ko from '../../src/i18n/locales/ko.json'
import { reducer } from '../../src/components/ui/use-toast'

const source = (path: string) => readFile(resolve(process.cwd(), path), 'utf8')

describe('External review regression fixes', () => {

    it('preserves native Tab traversal and assigns page cycling to modified keys', async () => {
        const [hook, normalize] = await Promise.all([
            source('src/hooks/useShortcuts.ts'),
            source('src/domain/shortcuts/normalize.ts'),
        ])

        expect(hook).toContain('if (shouldPreserveNativeTabNavigation(event)) return')
        expect(hook).toContain("event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey")
        expect(hook).toContain("chord === 'Ctrl+PageDown' || chord === 'Ctrl+PageUp'")
        expect(normalize).toContain("'Tab'")
        expect(normalize).toContain("'Shift+Tab'")
    })

    it('keeps three recent notifications instead of silently replacing each one', () => {
        let state = { toasts: [] as Array<{ id: string; title: string }> }
        for (const id of ['1', '2', '3', '4']) {
            state = reducer(state, {
                type: 'ADD_TOAST',
                toast: { id, title: id },
            }) as typeof state
        }

        expect(state.toasts.map(toast => toast.id)).toEqual(['4', '3', '2'])
    })

    it('describes the analysis provider that the current UI actually calls', () => {
        for (const locale of [ko, en, ja]) {
            expect(locale.smartTools.analysisDescription).toMatch(/Kaloscope/i)
            expect(locale.smartTools.analysisDescription).not.toMatch(/WD Tagger/i)
        }
    })

    it('keeps Enhance MAX visible with a V5 compatibility explanation', async () => {
        const [catalog, toolList, toolsOptions] = await Promise.all([
            source('src/domain/smart-tools/catalog.ts'),
            source('src/components/tools/ToolListBlock.tsx'),
            source('src/components/tools/ToolOptionsBlock.tsx'),
        ])

        expect(catalog).toContain("id: 'enhance'")
        expect(catalog).toContain("name: 'Enhance MAX'")
        expect(toolList).toContain('SMART_TOOLS_CATALOG')
        expect(toolsOptions).toContain('smartTools.enhanceMaxUnsupported')
        expect(toolsOptions).toContain('smartTools.enhanceMaxTooLarge')
        expect(ko.smartTools.enhanceMaxUnsupported).toContain('선택한 이미지 모델')
        expect(ko.smartTools.enhanceMaxTooLarge).toContain('80%')
    })
})
