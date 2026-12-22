/**
 * Rules that name a generated image (ADR-023). The folder half lives in scene-output-target.ts.
 *
 * Dependencies: none.
 * Interacts with: domain/workbench/types.ts (persisted settings), the output allocator and the naming controls.
 */

/** Virtual Scene id owning the editor record of the single-image mode; never listed as a Scene. */
export const SINGLE_IMAGE_SCENE_ID = 'single-image' as const
export const SINGLE_IMAGE_NAME = '단일 이미지' as const

export type OutputNamingMode = 'timestamp' | 'sequence'
export type OutputConflictChoice = 'suffix' | 'overwrite'

export interface OutputNamingRule {
    readonly mode: OutputNamingMode
    /** Sequence mode only: text placed before the number. */
    readonly prefix: string
    /** Sequence mode only: minimum digits, zero padded. */
    readonly digits: number
}

/** The Scene folder is remembered so a renamed duplicate or a restart never remaps saved images. */
export interface SceneFolderAssignment {
    readonly segment: string
    readonly parentFolderId: string
    /** Scene name the segment was derived from; a difference means the folder still has to follow a rename. */
    readonly sceneName: string
}

export interface SceneOutputSettings {
    readonly folder?: SceneFolderAssignment
    /** Explicit file name without extension; empty means the naming rule applies. */
    readonly fileName: string
    readonly naming: OutputNamingRule
    readonly conflict: OutputConflictChoice
    /** Highest number ever issued per prefix, so deleting the newest image never recycles its number. */
    readonly issuedNumbers?: Readonly<Record<string, number>>
}

export const MAX_SEQUENCE_DIGITS = 6

export const DEFAULT_SCENE_OUTPUT_SETTINGS: SceneOutputSettings = Object.freeze({
    fileName: '',
    naming: Object.freeze({ mode: 'timestamp' as const, prefix: '', digits: 1 }),
    conflict: 'suffix' as const,
})

const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001F\u007F]/g

/** Cleans a user-typed name or prefix without inventing a fallback; an unusable value becomes empty. */
export function cleanOutputNamePart(raw: string, maxLength = 120): string {
    return String(raw ?? '')
        .replace(INVALID_NAME_CHARS, '_')
        .replace(/^[.\s]+/, '')
        .slice(0, maxLength)
}

export function cleanExplicitFileName(raw: string): string {
    return cleanOutputNamePart(raw.replace(/\.(?:png|webp)$/i, '')).replace(/[.\s]+$/, '')
}

export function normalizeNamingRule(rule: Partial<OutputNamingRule> | undefined): OutputNamingRule {
    const digits = Math.round(Number(rule?.digits))
    return {
        mode: rule?.mode === 'sequence' ? 'sequence' : 'timestamp',
        prefix: cleanOutputNamePart(rule?.prefix ?? '', 60),
        digits: Number.isFinite(digits) ? Math.min(MAX_SEQUENCE_DIGITS, Math.max(1, digits)) : 1,
    }
}

export function normalizeSceneOutputSettings(value: Partial<SceneOutputSettings> | undefined): SceneOutputSettings {
    return {
        ...(value?.folder === undefined ? {} : { folder: value.folder }),
        ...(value?.issuedNumbers === undefined ? {} : { issuedNumbers: value.issuedNumbers }),
        fileName: value?.fileName ?? '',
        naming: normalizeNamingRule(value?.naming),
        conflict: value?.conflict === 'overwrite' ? 'overwrite' : 'suffix',
    }
}

const pad = (value: number, length: number): string => String(value).padStart(length, '0')

/** Local-time `YYYYMMDD_HHmmss`, the name used when neither a file name nor a sequence is set. */
export function timestampFileStem(at: Date): string {
    return `${at.getFullYear()}${pad(at.getMonth() + 1, 2)}${pad(at.getDate(), 2)}`
        + `_${pad(at.getHours(), 2)}${pad(at.getMinutes(), 2)}${pad(at.getSeconds(), 2)}`
}

export function sequenceFileStem(rule: OutputNamingRule, number: number): string {
    return `${rule.prefix}${pad(number, rule.digits)}`
}

/** Key of `issuedNumbers`; Windows treats prefixes differing only by case as the same files. */
export function sequenceCounterKey(rule: OutputNamingRule): string {
    return `n:${rule.prefix.toLowerCase()}`
}

/**
 * Next sequence number: one above the highest number on disk or ever issued. Gaps stay empty because
 * a recycled number would make older references silently point at a different picture.
 */
export function nextSequenceNumber(rule: OutputNamingRule, fileNames: readonly string[], issued = 0): number {
    const prefix = rule.prefix.toLowerCase()
    let highest = Number.isSafeInteger(issued) && issued > 0 ? issued : 0
    for (const name of fileNames) {
        const stem = name.replace(/\.(?:png|webp)$/i, '')
        if (stem === name || !stem.toLowerCase().startsWith(prefix)) continue
        const digits = stem.slice(prefix.length)
        if (!/^\d{1,7}$/.test(digits)) continue
        highest = Math.max(highest, Number(digits))
    }
    return highest + 1
}

/** How the allocator turns a rule into a final name. */
export type OutputNameRequest =
    | { readonly kind: 'name'; readonly stem: string; readonly replaceExisting: boolean }
    | { readonly kind: 'sequence'; readonly rule: OutputNamingRule; readonly issued: number }

/**
 * Priority: explicit file name, then the Scene's rule, then the creation time. Overwriting is honored only
 * for an explicit name; an automatic name that happens to exist belongs to an unrelated picture.
 */
export function resolveOutputNameRequest(input: {
    readonly settings: SceneOutputSettings
    readonly at: Date
    /** False for production and agent runs, where a repeated name would discard images already paid for. */
    readonly allowOverwrite: boolean
}): OutputNameRequest {
    const explicit = cleanExplicitFileName(input.settings.fileName)
    if (explicit) {
        return {
            kind: 'name',
            stem: explicit,
            replaceExisting: input.allowOverwrite && input.settings.conflict === 'overwrite',
        }
    }
    const rule = normalizeNamingRule(input.settings.naming)
    if (rule.mode === 'sequence') {
        return { kind: 'sequence', rule, issued: input.settings.issuedNumbers?.[sequenceCounterKey(rule)] ?? 0 }
    }
    return { kind: 'name', stem: timestampFileStem(input.at), replaceExisting: false }
}

/** User-facing sentence for the naming controls; always says what an empty name does. */
export function describeOutputNaming(settings: SceneOutputSettings): string {
    const explicit = cleanExplicitFileName(settings.fileName)
    if (explicit) {
        return settings.conflict === 'overwrite'
            ? `'${explicit}' 이름으로 저장돼요. 같은 이름이 있으면 기존 파일을 휴지통으로 옮기고 덮어써요.`
            : `'${explicit}' 이름으로 저장돼요. 같은 이름이 있으면 ${explicit}_1, ${explicit}_2처럼 번호를 붙여요.`
    }
    const rule = normalizeNamingRule(settings.naming)
    if (rule.mode === 'sequence') {
        const sample = [1, 2, 3].map(number => sequenceFileStem(rule, number)).join(', ')
        return `파일명 미지정 시 순번 규칙(${sample}…)으로 자동 저장됩니다.`
    }
    return '파일명 미지정 시 생성 시각으로 자동 저장됩니다.'
}
