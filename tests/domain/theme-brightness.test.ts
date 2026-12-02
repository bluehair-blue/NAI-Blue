import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
    clampBrightness,
    computeThemeTokens,
    DEFAULT_THEME_BRIGHTNESS,
    MAX_THEME_BRIGHTNESS,
    MIN_THEME_BRIGHTNESS,
    oklchContrastRatio,
    parseOklchChannel,
    type ResolvedThemeMode,
} from '@/domain/theme/brightness'

const SURFACES = ['background', 'canvas', 'card', 'muted', 'accent'] as const
const TEXT_TOKENS = [
    'foreground',
    'secondary-foreground',
    'muted-foreground',
    'accent-foreground',
    'primary',
    'destructive-text',
    'warning-text',
    'success-text',
    'info-text',
    'guide-strong',
    'guide-text',
    'guide-mark',
] as const

describe('theme brightness token solver', () => {
    it('matches draft pastel light and dark surface defaults identically at 75%', () => {
        const light = computeThemeTokens('light', DEFAULT_THEME_BRIGHTNESS)
        expect(light.card).toBe('0.945 0.013 265')
        expect(light.background).toBe('0.918 0.022 265')
        expect(light.canvas).toBe('0.891 0.011 265')
        expect(light.muted).toBe('0.871 0.028 265')
        expect(light.accent).toBe('0.851 0.052 265')
        expect(light.border).toBe('0.801 0.027 265')
        expect(light.input).toBe('0.721 0.034 265')

        const dark = computeThemeTokens('dark', DEFAULT_THEME_BRIGHTNESS)
        expect(dark.card).toBe('0.270 0.044 265')
        expect(dark.background).toBe('0.225 0.037 265')
        expect(dark.canvas).toBe('0.195 0.032 265')
        expect(dark.muted).toBe('0.300 0.045 265')
        expect(dark.accent).toBe('0.315 0.077 264')
        expect(dark.border).toBe('0.380 0.041 265')
        expect(dark.input).toBe('0.475 0.047 265')
    })

    it.each<ResolvedThemeMode>(['light', 'dark'])(
        'maintains WCAG >= 4.5:1 contrast for every text and status token across 0..100% in %s theme',
        (mode) => {
            for (let b = MIN_THEME_BRIGHTNESS; b <= MAX_THEME_BRIGHTNESS; b++) {
                const tokens = computeThemeTokens(mode, b)
                for (const surfaceKey of SURFACES) {
                    const surface = parseOklchChannel(tokens[surfaceKey])
                    for (const textKey of TEXT_TOKENS) {
                        const text = parseOklchChannel(tokens[textKey])
                        const ratio = oklchContrastRatio(text, surface)
                        expect(
                            ratio,
                            `${mode} b=${b}: ${textKey}(${tokens[textKey]}) on ${surfaceKey}(${tokens[surfaceKey]}) = ${ratio.toFixed(2)}:1`,
                        ).toBeGreaterThanOrEqual(4.5)
                    }
                }
            }
        },
    )

    it('increases surface lightness monotonically as brightness rises from 0 to 100', () => {
        for (const mode of ['light', 'dark'] as const) {
            const dim = parseOklchChannel(computeThemeTokens(mode, 0).background).l
            const mid = parseOklchChannel(computeThemeTokens(mode, 75).background).l
            const bright = parseOklchChannel(computeThemeTokens(mode, 100).background).l
            expect(dim).toBeLessThan(mid)
            expect(mid).toBeLessThan(bright)
        }
    })

    it('clamps non-finite and out-of-range brightness inputs safely', () => {
        expect(clampBrightness(Number.NaN)).toBe(DEFAULT_THEME_BRIGHTNESS)
        expect(clampBrightness(-15)).toBe(0)
        expect(clampBrightness(140)).toBe(100)
        expect(clampBrightness(74.6)).toBe(75)
    })

    it('matches static :root and .dark defaults in src/styles/globals.css at 75%', () => {
        const css = readFileSync(resolve(process.cwd(), 'src/styles/globals.css'), 'utf8')
        const lightBlock = css.match(/:root\s*\{([\s\S]*?)\n  \}/)?.[1] ?? ''
        const darkBlock = css.match(/\.dark\s*\{([\s\S]*?)\n  \}/)?.[1] ?? ''

        const parseBlock = (block: string) => {
            const map: Record<string, string> = {}
            for (const match of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) {
                map[match[1]] = match[2].trim()
            }
            return map
        }

        const cssLight = parseBlock(lightBlock)
        const cssDark = parseBlock(darkBlock)

        for (const [token, value] of Object.entries(computeThemeTokens('light', 75))) {
            expect(cssLight[token], `light :root --${token}`).toBe(value)
        }
        for (const [token, value] of Object.entries(computeThemeTokens('dark', 75))) {
            expect(cssDark[token], `dark .dark --${token}`).toBe(value)
        }
    })
})
