/**
 * Pure OKLCH theme surface & contrast solver for the per-theme brightness slider.
 *
 * Dependencies: none (pure domain math).
 * Interacts with: theme-store.ts (DOM CSS custom property updates) and Settings UI.
 * Why: guarantees WCAG >= 4.5:1 contrast for body, muted, primary, and status text
 * across every brightness level (0-100%, default 75%) in both light and dark themes
 * while matching the draft token values identically at the default 75%.
 */

export type ResolvedThemeMode = 'light' | 'dark'

export const DEFAULT_THEME_BRIGHTNESS = 75
export const MIN_THEME_BRIGHTNESS = 0
export const MAX_THEME_BRIGHTNESS = 100

export interface OklchColor {
    readonly l: number
    readonly c: number
    readonly h: number
}

export interface ThemeTokenMap {
    readonly background: string
    readonly canvas: string
    readonly card: string
    readonly popover: string
    readonly foreground: string
    readonly 'card-foreground': string
    readonly 'popover-foreground': string
    readonly secondary: string
    readonly 'secondary-foreground': string
    readonly muted: string
    readonly 'muted-foreground': string
    readonly accent: string
    readonly 'accent-foreground': string
    readonly border: string
    readonly input: string
    readonly primary: string
    readonly ring: string
    readonly 'destructive-text': string
    readonly 'warning-text': string
    readonly 'success-text': string
    readonly 'info-text': string
    readonly 'guide-strong': string
    readonly 'guide-text': string
    readonly 'guide-mark': string
}

export function clampBrightness(value: number): number {
    if (!Number.isFinite(value)) return DEFAULT_THEME_BRIGHTNESS
    return Math.round(Math.max(MIN_THEME_BRIGHTNESS, Math.min(MAX_THEME_BRIGHTNESS, value)))
}

export function formatOklchChannel(l: number, c: number, h: number): string {
    return `${l.toFixed(3)} ${c.toFixed(3)} ${Math.round(h)}`
}

export function parseOklchChannel(value: string): OklchColor {
    const [l, c, h] = value.trim().split(/\s+/).map(Number)
    return { l: l || 0, c: c || 0, h: h || 0 }
}

/**
 * Converts OKLCH to linear sRGB using Bjorn Ottosson's OKLab matrices,
 * clamping out-of-gamut channels into [0, 1].
 */
export function oklchToLinearSrgb({ l, c, h }: OklchColor): readonly [number, number, number] {
    const rad = (h * Math.PI) / 180
    const a = c * Math.cos(rad)
    const b = c * Math.sin(rad)

    const l_ = l + 0.3963377774 * a + 0.2158037573 * b
    const m_ = l - 0.1055613458 * a - 0.0638541728 * b
    const s_ = l - 0.0894841775 * a - 1.2914855480 * b

    const l3 = l_ * l_ * l_
    const m3 = m_ * m_ * m_
    const s3 = s_ * s_ * s_

    const r = +4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3
    const g = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3
    const bl = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3

    return [
        Math.max(0, Math.min(1, r)),
        Math.max(0, Math.min(1, g)),
        Math.max(0, Math.min(1, bl)),
    ]
}

/** WCAG 2.1 relative luminance from OKLCH. */
export function oklchRelativeLuminance(color: OklchColor): number {
    const [r, g, b] = oklchToLinearSrgb(color)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.1 contrast ratio (>= 1.0) between two OKLCH colors. */
export function oklchContrastRatio(first: OklchColor, second: OklchColor): number {
    const l1 = oklchRelativeLuminance(first)
    const l2 = oklchRelativeLuminance(second)
    const bright = Math.max(l1, l2)
    const dark = Math.min(l1, l2)
    return (bright + 0.05) / (dark + 0.05)
}

function adjustLightnessForContrast(
    initial: OklchColor,
    surfaces: readonly OklchColor[],
    minRatio: number,
    direction: 'darker' | 'lighter',
): OklchColor {
    const minContrast = (candidate: OklchColor) =>
        surfaces.reduce((lowest, surface) => Math.min(lowest, oklchContrastRatio(candidate, surface)), Infinity)

    if (minContrast(initial) >= minRatio) return initial

    let l = initial.l
    const step = direction === 'darker' ? -0.005 : 0.005
    while (l >= 0.05 && l <= 0.99) {
        l = Number((l + step).toFixed(3))
        const candidate: OklchColor = { l, c: initial.c, h: initial.h }
        if (minContrast(candidate) >= minRatio) return candidate
    }
    return { l: direction === 'darker' ? 0.05 : 0.99, c: initial.c, h: initial.h }
}

/**
 * Light theme brightness mapping (0..100, default 75):
 * - 75% maps to base = 0.945 (exact match with draft 토큰.css pastel surfaces:
 *   card 0.945, background 0.918, canvas 0.891, muted 0.871, accent 0.851).
 * - 0% maps to base = 0.870 (deeper matte pastel); 100% maps to base = 0.970.
 * All text and status text tokens are automatically verified against the darkest
 * interactive surface (accent) to maintain WCAG >= 4.5:1 across the entire range.
 */
function computeLightTokens(brightness: number): ThemeTokenMap {
    const b = clampBrightness(brightness)
    const base = Number((0.870 + (b / 100) * 0.100).toFixed(3))
    const gap = 0.027
    const chroma = 0.022
    const hue = 265
    const view = Number((base - 2 * gap).toFixed(3))

    const background: OklchColor = { l: Number((base - gap).toFixed(3)), c: chroma, h: hue }
    const canvas: OklchColor = { l: view, c: 0.011, h: hue }
    const card: OklchColor = { l: base, c: 0.013, h: hue }
    const muted: OklchColor = { l: Number((view - 0.020).toFixed(3)), c: 0.028, h: hue }
    const accent: OklchColor = { l: Number((view - 0.040).toFixed(3)), c: 0.052, h: hue }
    const border: OklchColor = { l: Number((view - 0.090).toFixed(3)), c: 0.027, h: hue }
    const input: OklchColor = { l: Number((view - 0.170).toFixed(3)), c: 0.034, h: hue }

    const surfaces = [card, background, canvas, muted, accent] as const

    const foreground = adjustLightnessForContrast({ l: 0.255, c: 0.045, h: hue }, surfaces, 7.0, 'darker')
    const secondaryFg = adjustLightnessForContrast({ l: 0.330, c: 0.045, h: hue }, surfaces, 5.5, 'darker')
    const mutedFg = adjustLightnessForContrast(
        { l: Number(Math.max(0.240, view - 0.450).toFixed(3)), c: 0.035, h: hue },
        surfaces,
        4.6,
        'darker',
    )
    const accentFg = adjustLightnessForContrast({ l: 0.345, c: 0.130, h: 264 }, surfaces, 5.0, 'darker')

    const primary = adjustLightnessForContrast({ l: 0.425, c: 0.195, h: 264 }, surfaces, 4.6, 'darker')
    const destructiveText = adjustLightnessForContrast({ l: 0.440, c: 0.215, h: 26 }, surfaces, 4.6, 'darker')
    const warningText = adjustLightnessForContrast({ l: 0.435, c: 0.105, h: 75 }, surfaces, 4.6, 'darker')
    const successText = adjustLightnessForContrast({ l: 0.435, c: 0.115, h: 150 }, surfaces, 4.6, 'darker')
    const infoText = adjustLightnessForContrast({ l: 0.425, c: 0.145, h: 250 }, surfaces, 4.6, 'darker')

    const guideStrong = adjustLightnessForContrast({ l: 0.200, c: 0.045, h: hue }, surfaces, 8.0, 'darker')
    const guideText = adjustLightnessForContrast({ l: 0.380, c: 0.040, h: hue }, surfaces, 4.6, 'darker')
    const guideMark = adjustLightnessForContrast({ l: 0.425, c: 0.195, h: 264 }, surfaces, 4.6, 'darker')

    return {
        background: formatOklchChannel(background.l, background.c, background.h),
        canvas: formatOklchChannel(canvas.l, canvas.c, canvas.h),
        card: formatOklchChannel(card.l, card.c, card.h),
        popover: formatOklchChannel(card.l, card.c, card.h),
        foreground: formatOklchChannel(foreground.l, foreground.c, foreground.h),
        'card-foreground': formatOklchChannel(foreground.l, foreground.c, foreground.h),
        'popover-foreground': formatOklchChannel(foreground.l, foreground.c, foreground.h),
        secondary: formatOklchChannel(muted.l, muted.c, muted.h),
        'secondary-foreground': formatOklchChannel(secondaryFg.l, secondaryFg.c, secondaryFg.h),
        muted: formatOklchChannel(muted.l, muted.c, muted.h),
        'muted-foreground': formatOklchChannel(mutedFg.l, mutedFg.c, mutedFg.h),
        accent: formatOklchChannel(accent.l, accent.c, accent.h),
        'accent-foreground': formatOklchChannel(accentFg.l, accentFg.c, accentFg.h),
        border: formatOklchChannel(border.l, border.c, border.h),
        input: formatOklchChannel(input.l, input.c, input.h),
        primary: formatOklchChannel(primary.l, primary.c, primary.h),
        ring: formatOklchChannel(primary.l, primary.c, primary.h),
        'destructive-text': formatOklchChannel(destructiveText.l, destructiveText.c, destructiveText.h),
        'warning-text': formatOklchChannel(warningText.l, warningText.c, warningText.h),
        'success-text': formatOklchChannel(successText.l, successText.c, successText.h),
        'info-text': formatOklchChannel(infoText.l, infoText.c, infoText.h),
        'guide-strong': formatOklchChannel(guideStrong.l, guideStrong.c, guideStrong.h),
        'guide-text': formatOklchChannel(guideText.l, guideText.c, guideText.h),
        'guide-mark': formatOklchChannel(guideMark.l, guideMark.c, guideMark.h),
    }
}

/**
 * Dark theme brightness mapping (0..100, default 75):
 * - 75% gives delta = 0.000 (exact match with draft 토큰.css dark surfaces:
 *   canvas 0.195, background 0.225, card 0.270, muted 0.300, accent 0.315).
 * - 0% gives delta = -0.090 (deep OLED ink dark); 100% gives delta = +0.030.
 * All text and status tokens are verified against the lightest surface (accent)
 * to keep WCAG >= 4.5:1 across the entire slider range.
 */
function computeDarkTokens(brightness: number): ThemeTokenMap {
    const b = clampBrightness(brightness)
    const delta = Number((((b - DEFAULT_THEME_BRIGHTNESS) / 100) * 0.12).toFixed(3))
    const hue = 265
    const shift = (baseL: number) => Number(Math.max(0.080, Math.min(0.960, baseL + delta)).toFixed(3))

    const background: OklchColor = { l: shift(0.225), c: 0.037, h: hue }
    const canvas: OklchColor = { l: shift(0.195), c: 0.032, h: hue }
    const card: OklchColor = { l: shift(0.270), c: 0.044, h: hue }
    const muted: OklchColor = { l: shift(0.300), c: 0.045, h: hue }
    const accent: OklchColor = { l: shift(0.315), c: 0.077, h: 264 }
    const border: OklchColor = { l: shift(0.380), c: 0.041, h: hue }
    const input: OklchColor = { l: shift(0.475), c: 0.047, h: hue }

    const surfaces = [canvas, background, card, muted, accent] as const

    const foreground = adjustLightnessForContrast({ l: 0.950, c: 0.008, h: hue }, surfaces, 7.0, 'lighter')
    const secondaryFg = adjustLightnessForContrast({ l: 0.915, c: 0.014, h: hue }, surfaces, 6.0, 'lighter')
    const mutedFg = adjustLightnessForContrast(
        { l: Number(Math.min(0.860, 0.750 + Math.max(0, delta)).toFixed(3)), c: 0.030, h: hue },
        surfaces,
        4.6,
        'lighter',
    )
    const accentFg = adjustLightnessForContrast({ l: 0.895, c: 0.050, h: 264 }, surfaces, 5.5, 'lighter')

    const primary = adjustLightnessForContrast({ l: 0.700, c: 0.155, h: 264 }, surfaces, 4.6, 'lighter')
    const destructiveText = adjustLightnessForContrast({ l: 0.740, c: 0.150, h: 25 }, surfaces, 4.6, 'lighter')
    const warningText = adjustLightnessForContrast({ l: 0.780, c: 0.140, h: 75 }, surfaces, 4.6, 'lighter')
    const successText = adjustLightnessForContrast({ l: 0.700, c: 0.160, h: 150 }, surfaces, 4.6, 'lighter')
    const infoText = adjustLightnessForContrast({ l: 0.720, c: 0.150, h: 250 }, surfaces, 4.6, 'lighter')

    const guideStrong = adjustLightnessForContrast({ l: 0.985, c: 0.004, h: hue }, surfaces, 8.0, 'lighter')
    const guideText = adjustLightnessForContrast({ l: 0.875, c: 0.018, h: hue }, surfaces, 5.5, 'lighter')
    const guideMark = adjustLightnessForContrast({ l: 0.780, c: 0.130, h: 264 }, surfaces, 5.0, 'lighter')

    return {
        background: formatOklchChannel(background.l, background.c, background.h),
        canvas: formatOklchChannel(canvas.l, canvas.c, canvas.h),
        card: formatOklchChannel(card.l, card.c, card.h),
        popover: formatOklchChannel(card.l, card.c, card.h),
        foreground: formatOklchChannel(foreground.l, foreground.c, foreground.h),
        'card-foreground': formatOklchChannel(foreground.l, foreground.c, foreground.h),
        'popover-foreground': formatOklchChannel(foreground.l, foreground.c, foreground.h),
        secondary: formatOklchChannel(muted.l, muted.c, muted.h),
        'secondary-foreground': formatOklchChannel(secondaryFg.l, secondaryFg.c, secondaryFg.h),
        muted: formatOklchChannel(muted.l, muted.c, muted.h),
        'muted-foreground': formatOklchChannel(mutedFg.l, mutedFg.c, mutedFg.h),
        accent: formatOklchChannel(accent.l, accent.c, accent.h),
        'accent-foreground': formatOklchChannel(accentFg.l, accentFg.c, accentFg.h),
        border: formatOklchChannel(border.l, border.c, border.h),
        input: formatOklchChannel(input.l, input.c, input.h),
        primary: formatOklchChannel(primary.l, primary.c, primary.h),
        ring: formatOklchChannel(primary.l, primary.c, primary.h),
        'destructive-text': formatOklchChannel(destructiveText.l, destructiveText.c, destructiveText.h),
        'warning-text': formatOklchChannel(warningText.l, warningText.c, warningText.h),
        'success-text': formatOklchChannel(successText.l, successText.c, successText.h),
        'info-text': formatOklchChannel(infoText.l, infoText.c, infoText.h),
        'guide-strong': formatOklchChannel(guideStrong.l, guideStrong.c, guideStrong.h),
        'guide-text': formatOklchChannel(guideText.l, guideText.c, guideText.h),
        'guide-mark': formatOklchChannel(guideMark.l, guideMark.c, guideMark.h),
    }
}

export function computeThemeTokens(mode: ResolvedThemeMode, brightness: number = DEFAULT_THEME_BRIGHTNESS): ThemeTokenMap {
    return mode === 'dark' ? computeDarkTokens(brightness) : computeLightTokens(brightness)
}

export function getThemeBaseLightness(mode: ResolvedThemeMode, brightness: number = DEFAULT_THEME_BRIGHTNESS): number {
    const tokens = computeThemeTokens(mode, brightness)
    return parseOklchChannel(tokens.card).l
}
