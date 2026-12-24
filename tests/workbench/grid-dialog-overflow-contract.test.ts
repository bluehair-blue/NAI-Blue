import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const SRC_DIR = join(ROOT, 'src')

function extractTopLevelCssRuleBody(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = css.match(new RegExp(`^${escaped}\\s*\\{([\\s\\S]*?)^\\}`, 'm'))
    return match?.[1] ?? ''
}

function expectClassTokens(snippet: string, requiredTokens: readonly string[]): void {
    const match = snippet.match(/className="([^"]+)"/)
    expect(match, `Missing className in snippet: ${snippet}`).not.toBeNull()
    const tokens = new Set((match?.[1] ?? '').split(/\s+/).filter(Boolean))
    for (const token of requiredTokens) {
        expect(tokens.has(token), `Expected class token "${token}" in "${match?.[1] ?? ''}"`).toBe(true)
    }
}

describe('Grid modal and card horizontal overflow guards', () => {
    it('constrains implicit grid columns to minmax(0, 1fr) on fixed-width modals, popovers, and cards', () => {
        const productionCss = readFileSync(join(SRC_DIR, 'styles/production-popup.css'), 'utf8')
        const imagesCss = readFileSync(join(SRC_DIR, 'styles/images-workbench.css'), 'utf8')
        const workbenchCss = readFileSync(join(SRC_DIR, 'styles/workbench.css'), 'utf8')

        for (const [css, selector] of [
            [productionCss, '.nb-prod-mini'],
            [productionCss, '.nb-prod-err-text'],
            [productionCss, '.nb-prod-rules'],
            [imagesCss, '.nb-pos-card'],
            [imagesCss, '.nb-scene-card'],
            [workbenchCss, '.nb-field'],
        ] as const) {
            const body = extractTopLevelCssRuleBody(css, selector)
            expect(body, `Missing top-level CSS rule for ${selector}`).not.toBe('')
            expect(body, `${selector} must declare grid-template-columns: minmax(0, 1fr)`).toMatch(
                /grid-template-columns\s*:\s*minmax\(0,\s*1fr\)/,
            )
        }

        // Long Scene and character names give way inside the dock and matrix bars instead of pushing the actions out.
        for (const [css, selector] of [
            [imagesCss, '.nb-dock-head'],
            [imagesCss, '.nb-dock-identity'],
            [imagesCss, '.nb-dock-title'],
            [productionCss, '.nb-matrix-head'],
            [productionCss, '.nb-matrix-chip-main > b'],
            [productionCss, '.nb-prod-row > b'],
        ] as const) {
            expect(extractTopLevelCssRuleBody(css, selector), `${selector} must be allowed to shrink`).toMatch(/min-width\s*:\s*0/)
        }

        const miniInputBody = extractTopLevelCssRuleBody(productionCss, '.nb-prod-mini-field input')
        expect(miniInputBody).toMatch(/width\s*:\s*100%/)
        expect(miniInputBody).toMatch(/min-width\s*:\s*0/)
    })

    it('truncates long unbroken titles in PairOverrideDialog and EditorBlock position popover without shrinking suffix labels', () => {
        const pairDialogTsx = readFileSync(join(SRC_DIR, 'components/production/PairOverrideDialog.tsx'), 'utf8')
        const headerDiv = pairDialogTsx.match(/<div\s+className="[^"]*items-baseline[^"]*">/)?.[0] ?? ''
        expectClassTokens(headerDiv, ['flex', 'min-w-0', 'whitespace-nowrap'])

        const titleBold = pairDialogTsx.match(/<b\s+className="[^"]*"\s+title=\{title\}>/)?.[0] ?? ''
        expectClassTokens(titleBold, ['min-w-0', 'truncate'])

        const suffixSpan = pairDialogTsx.match(/<span\s+className="[^"]*">이 조합에만<\/span>/)?.[0] ?? ''
        expectClassTokens(suffixSpan, ['shrink-0'])

        const editorBlockTsx = readFileSync(join(SRC_DIR, 'components/images/EditorBlock.tsx'), 'utf8')
        const posTitleBold = editorBlockTsx.match(/<b\s+className="[^"]*"\s+title=\{charName\}>/)?.[0] ?? ''
        expectClassTokens(posTitleBold, ['min-w-0', 'truncate'])
    })

    it('constrains Radix DialogContent single-column grid track to minmax(0, 1fr)', () => {
        const dialogTsx = readFileSync(join(SRC_DIR, 'components/ui/dialog.tsx'), 'utf8')
        expect(dialogTsx).toContain('grid-cols-[minmax(0,1fr)]')
    })
})
