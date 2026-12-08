import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
    clampBrightness,
    computeThemeTokens,
    DEFAULT_THEME_BRIGHTNESS,
    isInSrgbGamut,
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
    it('co-varies L, C, and H in blue pastel (light) and deep navy (dark) with unified cobalt/ultramarine point', () => {
        const lightDim = computeThemeTokens('light', 0)
        const lightDef = computeThemeTokens('light', DEFAULT_THEME_BRIGHTNESS)
        const lightBright = computeThemeTokens('light', 100)

        const lightDimBg = parseOklchChannel(lightDim.background)
        const lightDefBg = parseOklchChannel(lightDef.background)
        const lightBrightBg = parseOklchChannel(lightBright.background)
        expect(lightDimBg.l).toBeLessThan(lightDefBg.l)
        expect(lightDefBg.l).toBeLessThan(lightBrightBg.l)
        // Lower-L pastel raises chroma & deepens hue slightly to avoid muddy gray.
        expect(lightDimBg.c).toBeGreaterThan(lightDefBg.c)
        expect(lightDefBg.c).toBeGreaterThan(lightBrightBg.c)
        expect(lightDimBg.h).toBeGreaterThan(lightBrightBg.h)
        expect(lightDefBg.h).toBeGreaterThanOrEqual(244)
        expect(lightDefBg.h).toBeLessThanOrEqual(255)

        const darkDim = computeThemeTokens('dark', 0)
        const darkDef = computeThemeTokens('dark', DEFAULT_THEME_BRIGHTNESS)
        const darkBright = computeThemeTokens('dark', 100)

        const darkDimBg = parseOklchChannel(darkDim.background)
        const darkDefBg = parseOklchChannel(darkDef.background)
        const darkBrightBg = parseOklchChannel(darkBright.background)
        expect(darkDimBg.l).toBeLessThan(darkDefBg.l)
        expect(darkDefBg.l).toBeLessThan(darkBrightBg.l)
        // Deeper dark scales chroma smoothly with L and shifts from abyssal ocean slate to steel-ocean.
        expect(darkDimBg.c).toBeLessThan(darkDefBg.c)
        expect(darkDefBg.c).toBeLessThan(darkBrightBg.c)
        expect(darkDimBg.h).toBeGreaterThan(darkBrightBg.h)
        expect(darkDefBg.h).toBeGreaterThanOrEqual(235)
        expect(darkDefBg.h).toBeLessThanOrEqual(246)

        // Light keeps Cobalt/Ultramarine point; Dark uses luminous Glacier/Cerulean Azure point.
        for (const b of [0, 50, 75, 100]) {
            const lightPrimary = parseOklchChannel(computeThemeTokens('light', b).primary)
            expect(lightPrimary.h, `light b=${b} primary hue`).toBeGreaterThanOrEqual(256)
            expect(lightPrimary.h, `light b=${b} primary hue`).toBeLessThanOrEqual(261)

            const darkPrimary = parseOklchChannel(computeThemeTokens('dark', b).primary)
            expect(darkPrimary.h, `dark b=${b} primary hue`).toBeGreaterThanOrEqual(228)
            expect(darkPrimary.h, `dark b=${b} primary hue`).toBeLessThanOrEqual(238)
        }
    })

    it.each<ResolvedThemeMode>(['light', 'dark'])(
        'keeps every token inside sRGB gamut and >= 4.5:1 contrast across 0..100% in %s theme',
        (mode) => {
            for (let b = MIN_THEME_BRIGHTNESS; b <= MAX_THEME_BRIGHTNESS; b++) {
                const tokens = computeThemeTokens(mode, b)

                for (const [name, value] of Object.entries(tokens)) {
                    expect(isInSrgbGamut(parseOklchChannel(value)), `${mode} b=${b} --${name}(${value})`).toBe(true)
                }

                // Primary button text polarity contrast check.
                const primary = parseOklchChannel(tokens.primary)
                const primaryFg = parseOklchChannel(tokens['primary-foreground'])
                expect(
                    oklchContrastRatio(primaryFg, primary),
                    `${mode} b=${b}: primary-foreground on primary`,
                ).toBeGreaterThanOrEqual(4.5)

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
