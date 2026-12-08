/**
 * Pure OKLCH theme surface & contrast solver for the per-theme brightness slider.
 *
 * Dependencies: none (pure domain math).
 * Interacts with: theme-store.ts (DOM CSS custom property updates), globals.css defaults, and Settings UI.
 * Why: co-varies L, C, and H across the blue spectrum with sRGB gamut clamping and intrinsic
 * luminance awareness so light mode stays clear pastel blue (명청색), dark mode stays deep
 * cobalt/ultramarine navy (암청색), point color stays unified Cobalt/Ultramarine, and every
 * surface/box/text pair maintains WCAG >= 4.5:1 contrast across 0..100% (default 75%).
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
    readonly 'primary-foreground': string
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

function lerp(start: number, end: number, t: number): number {
    return start + (end - start) * t
}

export function formatOklchChannel(l: number, c: number, h: number): string {
    return `${l.toFixed(3)} ${c.toFixed(3)} ${Math.round(h)}`
}

export function parseOklchChannel(value: string): OklchColor {
    const [l, c, h] = value.trim().split(/\s+/).map(Number)
    return { l: l || 0, c: c || 0, h: h || 0 }
}

/**
 * Converts OKLCH to unclamped linear sRGB using Bjorn Ottosson's OKLab matrices.
 * Unclamped channels allow exact sRGB gamut detection before browser-side clipping can skew hue.
 */
export function oklchToUnclampedLinearSrgb({ l, c, h }: OklchColor): readonly [number, number, number] {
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

    return [r, g, bl]
}

export function isInSrgbGamut(color: OklchColor): boolean {
    const [r, g, b] = oklchToUnclampedLinearSrgb(color)
    const eps = 1e-6
    return r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps
}

/**
 * Clamps chroma downward into the displayable sRGB gamut at the given lightness and hue,
 * then rounds to the serialized channel precision so contrast checks match rendered CSS exactly.
 */
export function clampChromaToSrgbGamut(color: OklchColor): OklchColor {
    const l = Number(Math.max(0.01, Math.min(0.995, color.l)).toFixed(3))
    const h = Math.round(color.h)
    const targetC = Math.max(0, color.c)
    const initial: OklchColor = { l, c: Number(targetC.toFixed(3)), h }
    if (targetC === 0 || isInSrgbGamut(initial)) return initial

    let lo = 0
    let hi = targetC
    for (let i = 0; i < 18; i++) {
        const mid = (lo + hi) / 2
        if (isInSrgbGamut({ l, c: mid, h })) lo = mid
        else hi = mid
    }
    const safeC = Math.floor(lo * 1000) / 1000
    return { l, c: Number(safeC.toFixed(3)), h }
}

/**
 * Converts OKLCH to clamped linear sRGB for WCAG relative luminance calculation.
 */
export function oklchToLinearSrgb(color: OklchColor): readonly [number, number, number] {
    const [r, g, bl] = oklchToUnclampedLinearSrgb(color)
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

    const start = clampChromaToSrgbGamut(initial)
    if (minContrast(start) >= minRatio) return start

    let l = start.l
    const step = direction === 'darker' ? -0.005 : 0.005
    while (l >= 0.05 && l <= 0.99) {
        l = Number((l + step).toFixed(3))
        const candidate = clampChromaToSrgbGamut({ l, c: initial.c, h: initial.h })
        if (minContrast(candidate) >= minRatio) return candidate
    }
    return clampChromaToSrgbGamut({ l: direction === 'darker' ? 0.05 : 0.99, c: initial.c, h: initial.h })
}

/**
 * Light theme brightness mapping (0..100, default 75): 명청색 (clear pastel blue) + Cobalt/Ultramarine point.
 * - Higher brightness shifts cooler (H ~244-247) with airier low chroma to stay crisp rather than chalky cyan.
 * - Lower brightness gently deepens hue (H ~251-257) and raises chroma so surfaces remain pastel blue instead of muddy gray.
 * - Every surface, point, and text token moves coherently and stays inside sRGB gamut with WCAG >= 4.5:1.
 */
function computeLightTokens(brightness: number): ThemeTokenMap {
    const t = clampBrightness(brightness) / 100

    const card = clampChromaToSrgbGamut({
        l: lerp(0.876, 0.972, t),
        c: lerp(0.028, 0.010, t),
        h: lerp(251, 244, t),
    })
    const background = clampChromaToSrgbGamut({
        l: card.l - lerp(0.030, 0.024, t),
        c: lerp(0.038, 0.017, t),
        h: lerp(252, 245, t),
    })
    const canvas = clampChromaToSrgbGamut({
        l: card.l - lerp(0.056, 0.048, t),
        c: lerp(0.024, 0.011, t),
        h: lerp(251, 245, t),
    })
    const muted = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.026, 0.024, t),
        c: lerp(0.046, 0.024, t),
        h: lerp(254, 247, t),
    })
    const accent = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.048, 0.042, t),
        c: lerp(0.072, 0.046, t),
        h: lerp(257, 252, t),
    })
    const border = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.100, 0.088, t),
        c: lerp(0.044, 0.026, t),
        h: lerp(254, 248, t),
    })
    const input = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.165, 0.155, t),
        c: lerp(0.054, 0.034, t),
        h: lerp(256, 250, t),
    })

    const surfaces = [card, background, canvas, muted, accent] as const

    // Light polarity fixed to crisp icy white so button text never flips polarity mid-slider.
    const primaryForeground = clampChromaToSrgbGamut({ l: 0.985, c: 0.005, h: 248 })
    const primary = adjustLightnessForContrast(
        { l: lerp(0.415, 0.475, t), c: lerp(0.205, 0.218, t), h: lerp(261, 258, t) },
        [...surfaces, primaryForeground],
        4.6,
        'darker',
    )

    const foreground = adjustLightnessForContrast(
        { l: lerp(0.220, 0.255, t), c: lerp(0.056, 0.044, t), h: 258 },
        surfaces,
        7.0,
        'darker',
    )
    const secondaryFg = adjustLightnessForContrast(
        { l: lerp(0.295, 0.330, t), c: lerp(0.058, 0.046, t), h: 258 },
        surfaces,
        5.5,
        'darker',
    )
    const mutedFg = adjustLightnessForContrast(
        { l: lerp(0.390, 0.445, t), c: lerp(0.048, 0.038, t), h: 255 },
        surfaces,
        4.6,
        'darker',
    )
    const accentFg = adjustLightnessForContrast(
        { l: lerp(0.315, 0.365, t), c: lerp(0.145, 0.135, t), h: 259 },
        surfaces,
        5.0,
        'darker',
    )

    const destructiveText = adjustLightnessForContrast({ l: lerp(0.410, 0.455, t), c: 0.205, h: 26 }, surfaces, 4.6, 'darker')
    const warningText = adjustLightnessForContrast({ l: lerp(0.405, 0.450, t), c: 0.105, h: 72 }, surfaces, 4.6, 'darker')
    const successText = adjustLightnessForContrast({ l: lerp(0.405, 0.450, t), c: 0.115, h: 152 }, surfaces, 4.6, 'darker')
    const infoText = adjustLightnessForContrast({ l: lerp(0.405, 0.460, t), c: 0.165, h: 254 }, surfaces, 4.6, 'darker')

    const guideStrong = adjustLightnessForContrast({ l: lerp(0.185, 0.215, t), c: 0.050, h: 259 }, surfaces, 8.0, 'darker')
    const guideText = adjustLightnessForContrast({ l: lerp(0.355, 0.395, t), c: 0.046, h: 256 }, surfaces, 4.6, 'darker')
    const guideMark = primary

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
        'primary-foreground': formatOklchChannel(primaryForeground.l, primaryForeground.c, primaryForeground.h),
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
 * Dark theme brightness mapping (0..100, default 75): Deep Ocean Slate + Glacier/Cerulean Azure.
 * Calmer cool oceanic slate surfaces (H 235–246, restrained matte chroma) give crisp
 * tonal depth behind artwork and lower eye strain, paired with a clear cerulean-azure
 * accent (H 230–236) and ice-silver typography.
 *
 * Brightness 0%   -> abyssal midnight ocean (canvas L 0.116)
 * Brightness 75%  -> default deep ocean slate (canvas L 0.175)
 * Brightness 100% -> luminous steel-ocean slate (canvas L 0.194)
 */
function computeDarkTokens(brightness: number): ThemeTokenMap {
    const t = clampBrightness(brightness) / 100

    const canvas = clampChromaToSrgbGamut({
        l: lerp(0.116, 0.194, t),
        c: lerp(0.015, 0.023, t),
        h: lerp(246, 238, t),
    })
    const background = clampChromaToSrgbGamut({
        l: canvas.l + lerp(0.024, 0.030, t),
        c: lerp(0.018, 0.027, t),
        h: lerp(245, 237, t),
    })
    const card = clampChromaToSrgbGamut({
        l: canvas.l + lerp(0.056, 0.068, t),
        c: lerp(0.021, 0.032, t),
        h: lerp(243, 236, t),
    })
    const muted = clampChromaToSrgbGamut({
        l: card.l + lerp(0.028, 0.034, t),
        c: lerp(0.024, 0.035, t),
        h: lerp(242, 235, t),
    })
    const accent = clampChromaToSrgbGamut({
        l: card.l + lerp(0.048, 0.058, t),
        c: lerp(0.046, 0.064, t),
        h: lerp(236, 230, t),
    })
    const border = clampChromaToSrgbGamut({
        l: card.l + lerp(0.082, 0.094, t),
        c: lerp(0.022, 0.031, t),
        h: lerp(241, 235, t),
    })
    const input = clampChromaToSrgbGamut({
        l: card.l + lerp(0.140, 0.160, t),
        c: lerp(0.026, 0.036, t),
        h: lerp(240, 234, t),
    })

    const surfaces = [canvas, background, card, muted, accent] as const

    // Dark polarity fixed to deep abyssal ink on luminous cerulean-azure primary (>= 4.5:1 everywhere).
    const primaryForeground = clampChromaToSrgbGamut({ l: 0.138, c: 0.026, h: 244 })
    const primary = adjustLightnessForContrast(
        { l: lerp(0.715, 0.770, t), c: lerp(0.145, 0.132, t), h: lerp(236, 230, t) },
        [...surfaces, primaryForeground],
        4.6,
        'lighter',
    )

    const foreground = adjustLightnessForContrast(
        { l: lerp(0.935, 0.962, t), c: 0.008, h: 235 },
        surfaces,
        7.0,
        'lighter',
    )
    const secondaryFg = adjustLightnessForContrast(
        { l: lerp(0.880, 0.918, t), c: 0.014, h: 236 },
        surfaces,
        6.0,
        'lighter',
    )
    const mutedFg = adjustLightnessForContrast(
        { l: lerp(0.720, 0.790, t), c: lerp(0.022, 0.026, t), h: 236 },
        surfaces,
        4.6,
        'lighter',
    )
    const accentFg = adjustLightnessForContrast(
        { l: lerp(0.900, 0.945, t), c: 0.034, h: 232 },
        surfaces,
        5.5,
        'lighter',
    )

    const destructiveText = adjustLightnessForContrast({ l: lerp(0.725, 0.780, t), c: 0.155, h: 24 }, surfaces, 4.6, 'lighter')
    const warningText = adjustLightnessForContrast({ l: lerp(0.765, 0.815, t), c: 0.140, h: 78 }, surfaces, 4.6, 'lighter')
    const successText = adjustLightnessForContrast({ l: lerp(0.705, 0.760, t), c: 0.145, h: 158 }, surfaces, 4.6, 'lighter')
    const infoText = adjustLightnessForContrast({ l: lerp(0.725, 0.780, t), c: 0.135, h: 226 }, surfaces, 4.6, 'lighter')

    const guideStrong = adjustLightnessForContrast({ l: lerp(0.968, 0.986, t), c: 0.006, h: 235 }, surfaces, 8.0, 'lighter')
    const guideText = adjustLightnessForContrast({ l: lerp(0.845, 0.892, t), c: 0.016, h: 236 }, surfaces, 5.5, 'lighter')
    const guideMark = adjustLightnessForContrast({ l: lerp(0.745, 0.805, t), c: 0.125, h: 232 }, surfaces, 5.0, 'lighter')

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
        'primary-foreground': formatOklchChannel(primaryForeground.l, primaryForeground.c, primaryForeground.h),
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

export function getThemeBaseColor(mode: ResolvedThemeMode, brightness: number = DEFAULT_THEME_BRIGHTNESS): OklchColor {
    const tokens = computeThemeTokens(mode, brightness)
    return parseOklchChannel(tokens.card)
}
