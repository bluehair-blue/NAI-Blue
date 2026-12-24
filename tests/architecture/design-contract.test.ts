import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const SRC_DIR = join(ROOT, 'src')

// Existing canvas/pixel helpers that intentionally manipulate RGB/hex data.
// New UI and workbench modules must consume semantic OKLCH tokens from src/styles/globals.css.
const LEGACY_RAW_COLOR_ALLOWLIST = new Set([
    'src/lib/image-metadata-purge.ts',
    'src/services/agent/saved-artifact-image.ts',
    'src/services/nai/refs.ts',
])

const REQUIRED_CSS_TOKENS = [
    '--surface-view',
    '--surface-edit',
    '--background',
    '--canvas',
    '--card',
    '--primary',
    '--destructive-text',
    '--warning-text',
    '--success-text',
    '--info-text',
    '--text-meta',
    '--text-label',
    '--text-body',
    '--text-control',
    '--text-title',
    '--text-head',
    '--gap-pair',
    '--gap-inline',
    '--gap-field',
    '--gap-group',
    '--gap-panel',
    '--radius-control',
    '--touch-target',
    '--shadow-overlay',
    '--font-sans',
    '--font-mono',
    '--font-weight-body',
]

function walkSourceFiles(dir: string, exts: string[]): string[] {
    if (!existsSync(dir)) return []
    const out: string[] = []
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
            out.push(...walkSourceFiles(full, exts))
        } else if (exts.some((ext) => entry.name.endsWith(ext))) {
            out.push(full)
        }
    }
    return out
}

// Preserves string literals so patterns like "image/*" or "//cdn..." are never stripped as comments.
function stripCommentsPreservingStrings(source: string): string {
    return source.replace(
        /('(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
        (match, str) => (str ?? ''),
    )
}

describe('NAI Blue executable design & workspace contracts', () => {
    it('defines all semantic surface, typography, spacing, and status CSS tokens in globals.css', () => {
        const css = readFileSync(join(SRC_DIR, 'styles/globals.css'), 'utf8')
        for (const token of REQUIRED_CSS_TOKENS) {
            expect(css, `Missing required token ${token} in src/styles/globals.css`).toContain(`${token}:`)
        }
        expect(css).toContain('prefers-reduced-motion')
    })

    it('bans raw hex/rgb/hsl color literals outside the checked-in canvas/pixel allowlist', () => {
        const files = walkSourceFiles(SRC_DIR, ['.ts', '.tsx', '.css'])
        expect(files.length).toBeGreaterThan(0)
        // Exclude HTML numeric entities (&#039;) while catching CSS/JS hex, rgb(), hsl() colors.
        const rawColorPattern = /(?:(?<!&)#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b|\brgba?\(|\bhsla?\()/
        const violations: string[] = []
        for (const file of files) {
            const rel = relative(ROOT, file).replace(/\\/g, '/')
            if (LEGACY_RAW_COLOR_ALLOWLIST.has(rel)) continue
            const stripped = stripCommentsPreservingStrings(readFileSync(file, 'utf8'))
            const match = stripped.match(rawColorPattern)
            if (match) {
                violations.push(`${rel} (${match[0]})`)
            }
        }
        expect(violations, `New raw color literals found: ${violations.join(', ')}`).toEqual([])
    })

    it('bans Inter and Roboto as font defaults in src/', () => {
        const files = walkSourceFiles(SRC_DIR, ['.ts', '.tsx', '.css'])
        expect(files.length).toBeGreaterThan(0)
        const bannedFontPattern = /(?:['"](?:Inter|Roboto)(?:\s+Variable)?['"]|font-family\s*:[^;\n]*\b(?:Inter|Roboto)\b)/
        const violations: string[] = []
        for (const file of files) {
            const rel = relative(ROOT, file).replace(/\\/g, '/')
            const stripped = stripCommentsPreservingStrings(readFileSync(file, 'utf8'))
            if (bannedFontPattern.test(stripped)) {
                violations.push(rel)
            }
        }
        expect(violations).toEqual([])
    })

    it('bundles IBM Plex locally and never falls back to the old system faces', () => {
        const sources = [
            ...walkSourceFiles(SRC_DIR, ['.ts', '.tsx', '.css']),
            join(ROOT, 'index.html'),
            join(ROOT, 'tailwind.config.js'),
        ].map(file => ({ file: relative(ROOT, file), text: readFileSync(file, 'utf8') }))
        const outdated = /Pretendard|JetBrains Mono|D2Coding|Consolas|Malgun Gothic|cdn\.jsdelivr\.net|fonts\.googleapis/
        expect(sources.filter(({ text }) => outdated.test(text)).map(({ file }) => file)).toEqual([])

        const globals = readFileSync(join(SRC_DIR, 'styles/globals.css'), 'utf8')
        expect(globals).toMatch(/--font-sans: 'IBM Plex Sans KR', 'IBM Plex Sans', var\(--font-supplement\)/)
        expect(globals).toMatch(/--font-mono: 'IBM Plex Mono', 'IBM Plex Sans KR', var\(--font-supplement\)/)
        const tailwind = readFileSync(join(ROOT, 'tailwind.config.js'), 'utf8')
        expect(tailwind).toMatch(/sans: \['var\(--font-sans\)'\]/)
        expect(tailwind).toMatch(/mono: \['var\(--font-mono\)'\]/)

        const faces = readFileSync(join(SRC_DIR, 'styles/fonts.css'), 'utf8')
        const files = [...faces.matchAll(/url\('([^']+)'\)/g)].map(match => match[1])
        expect(files.length).toBeGreaterThan(0)
        for (const file of files) expect(existsSync(join(SRC_DIR, 'styles', file)), file).toBe(true)
    })

    it('keeps mono for keys, codes and identifiers only', () => {
        const monoSelectors = ['.nb-kbd', '.nb-keys-btn', '.nb-err-corr-value', '.nb-err-tech-kv dd', '.nb-err-tech-pre', '.nb-token-piece']
        const monoFiles = ['AppErrorBoundary.tsx', 'AgentCommandPanel.tsx', 'DeviceConnectionPanel.tsx', 'bootstrap.ts']
        const strayRules = walkSourceFiles(join(SRC_DIR, 'styles'), ['.css']).flatMap(file => (
            [...stripCommentsPreservingStrings(readFileSync(file, 'utf8')).matchAll(/([^{};]+)\{([^{}]*)\}/g)]
                .filter(([, , body]) => /font(?:-family)?:[^;]*var\(--font-mono/.test(body))
                .map(([, selector]) => selector.trim())
        )).filter(selector => !monoSelectors.includes(selector))
        expect(strayRules).toEqual([])
        const strayFiles = walkSourceFiles(SRC_DIR, ['.ts', '.tsx'])
            .filter(file => /\bfont-mono\b/.test(readFileSync(file, 'utf8')))
            .filter(file => !monoFiles.some(name => file.endsWith(name)))
        expect(strayFiles.map(file => relative(ROOT, file))).toEqual([])
    })

    it('spaces the images workbench with gap tokens from 8px up', () => {
        for (const rel of ['styles/images-workbench.css', 'styles/launch-wiki.css']) {
            const css = stripCommentsPreservingStrings(readFileSync(join(SRC_DIR, rel), 'utf8'))
            const raw = [...css.matchAll(/^\s*((?:row-|column-)?gap|padding[a-z-]*|margin[a-z-]*):([^;]*);/gm)]
                .filter(([, , value]) => [...value.matchAll(/(\d+(?:\.\d+)?)px/g)].some(([, size]) => Number(size) >= 8))
                .map(([rule]) => `${rel}: ${rule.trim()}`)
            expect(raw).toEqual([])
        }
    })

    // Hardened from ablation eval recurring failure modes (>= 2 replicates):
    it('bans decorative shadow/blur/gradient chrome and unguarded keydown shortcuts in workbench components', () => {
        const workbenchDir = join(SRC_DIR, 'components/workbench')
        const decorativeChrome = /\b(?:shadow-(?:sm|md|lg|xl|2xl)|drop-shadow-|backdrop-blur|bg-gradient-)\b/
        const chromeViolations: string[] = []
        const keydownViolations: string[] = []

        for (const file of walkSourceFiles(workbenchDir, ['.ts', '.tsx'])) {
            const rel = relative(ROOT, file).replace(/\\/g, '/')
            const stripped = stripCommentsPreservingStrings(readFileSync(file, 'utf8'))
            const m = stripped.match(decorativeChrome)
            if (m) chromeViolations.push(`${rel} (${m[0]})`)

            if (/addEventListener\s*\(\s*['"]keydown['"]/.test(stripped)) {
                const hasGuard = /\b(?:isComposing|isEditableTarget|isEditableElement|isContentEditable|normalizeKeyboardEvent|shouldIgnoreShortcut)\b|['"](?:INPUT|TEXTAREA)['"]/.test(stripped)
                if (!hasGuard) keydownViolations.push(rel)
            }
        }
        expect(chromeViolations, `Decorative chrome in workbench components: ${chromeViolations.join(', ')}`).toEqual([])
        expect(keydownViolations, `Workbench keydown listener missing editable-target/IME guard: ${keydownViolations.join(', ')}`).toEqual([])
    })

    it('bans backdrop-filter blur and raw oklch(0 0 0) literals in src/styles CSS and Inter/glow/gradient in index.html', () => {
        const cssFiles = walkSourceFiles(join(SRC_DIR, 'styles'), ['.css'])
        const blurViolations: string[] = []
        const rawBlackViolations: string[] = []
        for (const file of cssFiles) {
            const rel = relative(ROOT, file).replace(/\\/g, '/')
            const stripped = stripCommentsPreservingStrings(readFileSync(file, 'utf8'))
            if (/backdrop-filter\s*:\s*[^;]*blur\(/i.test(stripped)) blurViolations.push(rel)
            if (/oklch\(\s*0\s+0\s+0\b/i.test(stripped)) rawBlackViolations.push(rel)
        }
        expect(blurViolations, `CSS backdrop-filter blur found: ${blurViolations.join(', ')}`).toEqual([])
        expect(rawBlackViolations, `Raw oklch(0 0 0) literal found: ${rawBlackViolations.join(', ')}`).toEqual([])

        const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8')
        expect(indexHtml).not.toMatch(/family=Inter|['"](?:Inter|Roboto)['"]/i)
        expect(indexHtml).not.toMatch(/drop-shadow\(|linear-gradient\(/i)
    })

    it('keeps header and action bars on one row', () => {
        const oneRowBars = [
            'nb-overflow-row', 'nb-gallery-head', 'nb-wiki-head', 'nb-batch-bar', 'nb-fp-head', 'nb-dock-head', 'nb-editor-foot',
            'nb-pe-head', 'nb-pe-foot', 'nb-fp-order-bar', 'nb-ref-head', 'nb-rec-head', 'nb-rec-info', 'nb-matrix-head',
            'nb-lib-main-head', 'nb-lib-batch-bar', 'nb-lab-head', 'nb-lib-head-bar', 'nb-tool-stage-head', 'nb-ds-head',
            'nb-agent-section-head', 'nb-zone-actions',
        ]
        const css = walkSourceFiles(join(SRC_DIR, 'styles'), ['.css'])
            .map(file => stripCommentsPreservingStrings(readFileSync(file, 'utf8')))
            .join('\n')
        for (const bar of oneRowBars) {
            const rules = [...css.matchAll(new RegExp(`([^{}]*\\.${bar}(?![\\w-])[^{}]*)\\{([^{}]*)\\}`, 'g'))]
            expect(rules.length, `.${bar} is not styled anymore; update this list`).toBeGreaterThan(0)
            const wrapping = rules
                .filter(([, selector, body]) => /flex-wrap\s*:\s*wrap/.test(body)
                    && selector.split(',').some(part => part.trim().endsWith(`.${bar}`)))
                .map(([, selector]) => selector.trim())
            expect(wrapping, `Bars that wrap to a second row: ${wrapping.join(', ')}`).toEqual([])
        }
    })

    it('ignores generated .vitest artifacts in .gitignore', () => {
        const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8')
        expect(gitignore).toMatch(/^\.vitest\/?$/m)
    })

    it('keeps origin remote pointed at bluehair-blue/NAI-Blue (not retired private review repo) when configured', () => {
        const gitConfigPath = join(ROOT, '.git/config')
        if (!existsSync(gitConfigPath)) return
        const config = readFileSync(gitConfigPath, 'utf8')
        const originBlock = config.match(/\[remote "origin"\]([\s\S]*?)(?:\n\[|$)/)?.[1]
        if (!originBlock) return
        const url = originBlock.match(/url\s*=\s*(.+)/)?.[1]?.trim()
        if (!url) return
        expect(url).toMatch(/github\.com[:/]bluehair-blue\/NAI-Blue(?:\.git)?$/i)
    })
})
