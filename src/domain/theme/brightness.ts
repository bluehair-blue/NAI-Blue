/**
 * Pure OKLCH theme surface & contrast solver for the per-theme brightness slider.
 *
 * Dependencies: none (pure domain math).
 * Interacts with: theme-sync.ts / theme-store.ts, globals.css defaults, and Settings UI.
 * Why: uses ISO 12646 color-critical achromatic neutrals (C <= 0.004) across light and dark
 * surfaces with a unified Pure Cobalt Blue primary accent (H = 260deg) while guaranteeing
 * sRGB gamut compliance and WCAG >= 4.5:1 contrast across 0..100% brightness (default 75%).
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

const PURE_BLUE_HUE = 260

/**
 * Light theme brightness mapping (0..100, default 75):
 * ISO 12646 neutral white/gray 3-tier surfaces (C <= 0.004) + Pure Cobalt Blue (H = 260).
 */
function computeLightTokens(brightness: number): ThemeTokenMap {
    const t = clampBrightness(brightness) / 100

    const card = clampChromaToSrgbGamut({
        l: lerp(0.910, 0.988, t),
        c: 0.001,
        h: PURE_BLUE_HUE,
    })
    const background = clampChromaToSrgbGamut({
        l: card.l - lerp(0.032, 0.026, t),
        c: 0.002,
        h: PURE_BLUE_HUE,
    })
    const canvas = clampChromaToSrgbGamut({
        l: card.l - lerp(0.064, 0.052, t),
        c: 0.003,
        h: PURE_BLUE_HUE,
    })
    const muted = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.032, 0.028, t),
        c: 0.003,
        h: PURE_BLUE_HUE,
    })
    const accent = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.036, 0.030, t),
        c: lerp(0.044, 0.034, t),
        h: PURE_BLUE_HUE,
    })
    const border = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.105, 0.090, t),
        c: 0.003,
        h: PURE_BLUE_HUE,
    })
    const input = clampChromaToSrgbGamut({
        l: canvas.l - lerp(0.175, 0.160, t),
        c: 0.004,
        h: PURE_BLUE_HUE,
    })

    const surfaces = [card, background, canvas, muted, accent] as const

    const primaryForeground = clampChromaToSrgbGamut({ l: 0.990, c: 0.002, h: PURE_BLUE_HUE })
    const primary = adjustLightnessForContrast(
        { l: lerp(0.450, 0.495, t), c: 0.210, h: PURE_BLUE_HUE },
        [...surfaces, primaryForeground],
        4.6,
        'darker',
    )

    const foreground = adjustLightnessForContrast(
        { l: lerp(0.165, 0.195, t), c: 0.003, h: PURE_BLUE_HUE },
        surfaces,
        8.0,
        'darker',
    )
    const secondaryFg = adjustLightnessForContrast(
        { l: lerp(0.275, 0.305, t), c: 0.003, h: PURE_BLUE_HUE },
        surfaces,
        6.0,
        'darker',
    )
    const mutedFg = adjustLightnessForContrast(
        { l: lerp(0.405, 0.455, t), c: 0.004, h: PURE_BLUE_HUE },
        surfaces,
        4.6,
        'darker',
    )
    const accentFg = adjustLightnessForContrast(
        { l: lerp(0.320, 0.370, t), c: 0.155, h: PURE_BLUE_HUE },
        surfaces,
        5.0,
        'darker',
    )

    const destructiveText = adjustLightnessForContrast({ l: lerp(0.420, 0.465, t), c: 0.205, h: 26 }, surfaces, 4.6, 'darker')
    const warningText = adjustLightnessForContrast({ l: lerp(0.415, 0.460, t), c: 0.105, h: 72 }, surfaces, 4.6, 'darker')
    const successText = adjustLightnessForContrast({ l: lerp(0.415, 0.460, t), c: 0.115, h: 152 }, surfaces, 4.6, 'darker')
    const infoText = adjustLightnessForContrast({ l: lerp(0.420, 0.470, t), c: 0.185, h: PURE_BLUE_HUE }, surfaces, 4.6, 'darker')

    const guideStrong = adjustLightnessForContrast({ l: lerp(0.155, 0.185, t), c: 0.003, h: PURE_BLUE_HUE }, surfaces, 8.5, 'darker')
    const guideText = adjustLightnessForContrast({ l: lerp(0.355, 0.400, t), c: 0.004, h: PURE_BLUE_HUE }, surfaces, 4.6, 'darker')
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
 * Dark theme brightness mapping (0..100, default 75):
 * ISO 12646 achromatic obsidian/charcoal/graphite 3-tier surfaces (C <= 0.004)
 * paired with Pure Cobalt Blue accent (H = 260) and crisp neutral ink typography.
 */
function computeDarkTokens(brightness: number): ThemeTokenMap {
    const t = clampBrightness(brightness) / 100

    const canvas = clampChromaToSrgbGamut({
        l: lerp(0.085, 0.160, t),
        c: 0.002,
        h: PURE_BLUE_HUE,
    })
    const background = clampChromaToSrgbGamut({
        l: canvas.l + lerp(0.036, 0.042, t),
        c: 0.002,
        h: PURE_BLUE_HUE,
    })
    const card = clampChromaToSrgbGamut({
        l: canvas.l + lerp(0.072, 0.082, t),
        c: 0.003,
        h: PURE_BLUE_HUE,
    })
    const muted = clampChromaToSrgbGamut({
        l: card.l + lerp(0.028, 0.032, t),
        c: 0.003,
        h: PURE_BLUE_HUE,
    })
    const accent = clampChromaToSrgbGamut({
        l: card.l + lerp(0.034, 0.040, t),
        c: lerp(0.042, 0.048, t),
        h: PURE_BLUE_HUE,
    })
    const border = clampChromaToSrgbGamut({
        l: card.l + lerp(0.075, 0.085, t),
        c: 0.003,
        h: PURE_BLUE_HUE,
    })
    const input = clampChromaToSrgbGamut({
        l: card.l + lerp(0.145, 0.155, t),
        c: 0.004,
        h: PURE_BLUE_HUE,
    })

    const surfaces = [canvas, background, card, muted, accent] as const

    const primaryForeground = clampChromaToSrgbGamut({ l: 0.115, c: 0.002, h: PURE_BLUE_HUE })
    const primary = adjustLightnessForContrast(
        { l: lerp(0.610, 0.665, t), c: 0.205, h: PURE_BLUE_HUE },
        [...surfaces, primaryForeground],
        4.6,
        'lighter',
    )

    const foreground = adjustLightnessForContrast(
        { l: lerp(0.935, 0.960, t), c: 0.002, h: PURE_BLUE_HUE },
        surfaces,
        8.0,
        'lighter',
    )
    const secondaryFg = adjustLightnessForContrast(
        { l: lerp(0.865, 0.900, t), c: 0.003, h: PURE_BLUE_HUE },
        surfaces,
        6.0,
        'lighter',
    )
    const mutedFg = adjustLightnessForContrast(
        { l: lerp(0.715, 0.775, t), c: 0.004, h: PURE_BLUE_HUE },
        surfaces,
        4.6,
        'lighter',
    )
    const accentFg = adjustLightnessForContrast(
        { l: lerp(0.895, 0.935, t), c: 0.045, h: PURE_BLUE_HUE },
        surfaces,
        5.5,
        'lighter',
    )

    const destructiveText = adjustLightnessForContrast({ l: lerp(0.715, 0.770, t), c: 0.160, h: 24 }, surfaces, 4.6, 'lighter')
    const warningText = adjustLightnessForContrast({ l: lerp(0.755, 0.805, t), c: 0.145, h: 78 }, surfaces, 4.6, 'lighter')
    const successText = adjustLightnessForContrast({ l: lerp(0.700, 0.755, t), c: 0.145, h: 158 }, surfaces, 4.6, 'lighter')
    const infoText = adjustLightnessForContrast({ l: lerp(0.650, 0.710, t), c: 0.165, h: PURE_BLUE_HUE }, surfaces, 4.6, 'lighter')

    const guideStrong = adjustLightnessForContrast({ l: lerp(0.960, 0.985, t), c: 0.002, h: PURE_BLUE_HUE }, surfaces, 8.5, 'lighter')
    const guideText = adjustLightnessForContrast({ l: lerp(0.835, 0.885, t), c: 0.003, h: PURE_BLUE_HUE }, surfaces, 5.5, 'lighter')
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

export function computeThemeTokens(mode: ResolvedThemeMode, brightness: number = DEFAULT_THEME_BRIGHTNESS): ThemeTokenMap {
    return mode === 'dark' ? computeDarkTokens(brightness) : computeLightTokens(brightness)
}

export function getThemeBaseColor(mode: ResolvedThemeMode, brightness: number = DEFAULT_THEME_BRIGHTNESS): OklchColor {
    const tokens = computeThemeTokens(mode, brightness)
    return parseOklchChannel(tokens.card)
}
