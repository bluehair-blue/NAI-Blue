/**
 * Pure parser for NovelAI `.naiv4vibe` pre-encoded Vibe Transfer bundles.
 *
 * Dependencies: none (pure domain).
 * Interacts with: services/workbench/reference-image-service.ts, unit tests.
 * Why: extracts model-keyed pre-encoded vibe encodings & information_extracted values
 * so pre-encoded vibes cost 0 encoding Anlas and never mismatch target models.
 */

export interface ParsedVibeEncoding {
    readonly modelKey: string
    readonly modelIds: readonly string[]
    readonly informationExtracted: number
    readonly encodingBase64: string
}

export interface ParsedNaiv4VibeBundle {
    readonly name: string
    readonly previewImageBase64: string | null
    readonly encodings: readonly ParsedVibeEncoding[]
}

const VIBE_MODEL_KEY_MAP: Readonly<Record<string, readonly string[]>> = Object.freeze({
    'v4-5full': ['nai-diffusion-4-5-full'],
    'v4-5curated': ['nai-diffusion-4-5-curated'],
    'v4full': ['nai-diffusion-4-full'],
    'v4curated': ['nai-diffusion-4-curated-preview'],
    'nai-diffusion-4-5-full': ['nai-diffusion-4-5-full'],
    'nai-diffusion-4-5-curated': ['nai-diffusion-4-5-curated'],
    'nai-diffusion-4-full': ['nai-diffusion-4-full'],
    'nai-diffusion-4-curated-preview': ['nai-diffusion-4-curated-preview'],
})

function resolveModelIdsForVibeKey(rawKey: string): readonly string[] {
    const normalized = rawKey.trim().toLowerCase()
    const mapped = VIBE_MODEL_KEY_MAP[normalized]
    if (mapped) return mapped
    if (normalized.includes('4-5') || normalized.includes('4.5')) {
        return normalized.includes('curated') ? ['nai-diffusion-4-5-curated'] : ['nai-diffusion-4-5-full']
    }
    if (normalized.includes('v4') || normalized.includes('diffusion-4')) {
        return normalized.includes('curated') ? ['nai-diffusion-4-curated-preview'] : ['nai-diffusion-4-full']
    }
    return [rawKey]
}

function clampIe(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 1
    return Math.max(0.01, Math.min(1, Number(value.toFixed(2))))
}

function normalizeBase64Preview(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (trimmed.startsWith('data:image/')) return trimmed
    return `data:image/png;base64,${trimmed}`
}

/**
 * Parses a `.naiv4vibe` JSON string (both single-vibe and bundle formats).
 * Returns null if the JSON is malformed or contains no valid vibe encodings.
 */
export function parseNaiv4VibeJson(rawJson: string, fallbackName = 'Vibe'): ParsedNaiv4VibeBundle | null {
    let parsed: unknown
    try {
        parsed = JSON.parse(rawJson)
    } catch {
        return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const root = parsed as Record<string, unknown>

    // Bundle format may wrap an array in `vibes`; pick the first valid entry if present.
    const candidate = Array.isArray(root.vibes) && root.vibes.length > 0 && typeof root.vibes[0] === 'object' && root.vibes[0] !== null
        ? (root.vibes[0] as Record<string, unknown>)
        : root

    const name = typeof candidate.name === 'string' && candidate.name.trim().length > 0
        ? candidate.name.trim()
        : fallbackName
    const previewImageBase64 = normalizeBase64Preview(candidate.image)

    const encodings: ParsedVibeEncoding[] = []
    const encodingsObj = candidate.encodings
    if (encodingsObj && typeof encodingsObj === 'object' && !Array.isArray(encodingsObj)) {
        for (const [modelKey, modelBucket] of Object.entries(encodingsObj as Record<string, unknown>)) {
            if (!modelBucket || typeof modelBucket !== 'object' || Array.isArray(modelBucket)) continue
            const modelIds = resolveModelIdsForVibeKey(modelKey)
            for (const entryValue of Object.values(modelBucket as Record<string, unknown>)) {
                if (!entryValue || typeof entryValue !== 'object' || Array.isArray(entryValue)) continue
                const entry = entryValue as Record<string, unknown>
                const encoding = typeof entry.encoding === 'string' ? entry.encoding.trim() : ''
                if (!encoding) continue
                const params = entry.params && typeof entry.params === 'object'
                    ? (entry.params as Record<string, unknown>)
                    : null
                const ie = clampIe(params?.information_extracted ?? entry.information_extracted)
                encodings.push({
                    modelKey,
                    modelIds,
                    informationExtracted: ie,
                    encodingBase64: encoding,
                })
            }
        }
    }

    if (encodings.length === 0) return null
    return { name, previewImageBase64, encodings }
}

/**
 * Picks the best pre-encoded vibe for a target model and requested `informationExtracted`.
 * Returns exact-model match closest to requested IE (within 0.01 tolerance first, else exact model fallback).
 */
export function selectVibeEncodingForModel(
    encodings: readonly ParsedVibeEncoding[],
    modelId: string,
    requestedIe: number,
): ParsedVibeEncoding | null {
    const exactModel = encodings.filter(item => item.modelIds.includes(modelId))
    if (exactModel.length === 0) return null
    const roundedTarget = Number(requestedIe.toFixed(2))
    const exactIe = exactModel.find(item => Math.abs(item.informationExtracted - roundedTarget) < 0.005)
    if (exactIe) return exactIe
    return [...exactModel].sort(
        (a, b) => Math.abs(a.informationExtracted - roundedTarget) - Math.abs(b.informationExtracted - roundedTarget),
    )[0] ?? null
}
