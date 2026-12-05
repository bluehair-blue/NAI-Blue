/**
 * Pure domain planner and validator for single & batch image file renaming.
 *
 * Dependencies: domain/image-index/types.ts only.
 * Supports templates: `{name}`, `{index}`, `{index:000}`, `{datetime}`,
 * `{datetime:YYYYMMDD}`, `{datetime:YYYYMMDD_HHmmss}`, `{seed}`.
 */

import type { FileRenameSpec } from './types'

export interface RenameCandidateItem {
    readonly id: string
    readonly fileName: string
    readonly createdAt: number
    readonly mtimeMs: number
    readonly seed: number | null
}

export interface RenamePreviewRow {
    readonly imageId: string
    readonly oldFileName: string
    readonly newFileName: string
    readonly unchanged: boolean
    readonly error: string | null
}

export interface RenamePlanResult {
    readonly rows: readonly RenamePreviewRow[]
    readonly specs: readonly FileRenameSpec[]
    readonly valid: boolean
    readonly errorCount: number
}

const FORBIDDEN_CHARS_RE = /[<>:"/\\|?*\u0000-\u001f]/
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const MAX_FILENAME_LENGTH = 200

export function splitFileName(fileName: string): { readonly stem: string; readonly ext: string } {
    const dot = fileName.lastIndexOf('.')
    if (dot <= 0 || dot === fileName.length - 1) {
        return { stem: fileName, ext: '' }
    }
    return {
        stem: fileName.slice(0, dot),
        ext: fileName.slice(dot),
    }
}

export function validateFileName(fileName: string): string | null {
    if (!fileName || fileName.trim().length === 0) {
        return '파일 이름이 비어 있어요.'
    }
    if (fileName === '.' || fileName === '..' || fileName.includes('..')) {
        return '상대 경로 기호(..)는 사용할 수 없어요.'
    }
    if (FORBIDDEN_CHARS_RE.test(fileName)) {
        return '파일 이름에 사용할 수 없는 문자(< > : " / \\ | ? *)가 들어 있어요.'
    }
    if (/[.\s]$/.test(fileName)) {
        return '파일 이름은 마침표(.)나 공백으로 끝날 수 없어요.'
    }
    if (WINDOWS_RESERVED_RE.test(fileName)) {
        return 'Windows 시스템 예약 이름(CON, PRN, AUX, NUL 등)은 사용할 수 없어요.'
    }
    if (fileName.length > MAX_FILENAME_LENGTH) {
        return `파일 이름은 ${MAX_FILENAME_LENGTH}자 이하여야 해요.`
    }
    return null
}

function pad2(n: number): string {
    return String(n).padStart(2, '0')
}

function formatDateToken(timestampMs: number, pattern: string): string {
    const d = new Date(Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : Date.now())
    const tokens: Record<string, string> = {
        YYYY: String(d.getFullYear()),
        MM: pad2(d.getMonth() + 1),
        DD: pad2(d.getDate()),
        HH: pad2(d.getHours()),
        mm: pad2(d.getMinutes()),
        ss: pad2(d.getSeconds()),
    }
    return pattern.replace(/YYYY|MM|DD|HH|mm|ss/g, match => tokens[match] ?? match)
}

export function renderRenameTemplate(
    template: string,
    item: RenameCandidateItem,
    batchIndex: number,
    startNumber = 1,
): string {
    const { stem, ext } = splitFileName(item.fileName)
    const num = startNumber + batchIndex
    const ts = item.createdAt > 0 ? item.createdAt : item.mtimeMs

    const rendered = template.replace(/\{([a-zA-Z]+)(?::([^}]+))?\}/g, (_match, rawKey: string, arg?: string) => {
        const key = rawKey.toLowerCase()
        if (key === 'name') return stem
        if (key === 'index') {
            const width = arg && /^0+$/.test(arg) ? arg.length : 1
            return String(num).padStart(width, '0')
        }
        if (key === 'datetime') {
            return formatDateToken(ts, arg || 'YYYYMMDD')
        }
        if (key === 'seed') {
            return item.seed !== null && Number.isFinite(item.seed) ? String(item.seed) : 'noseed'
        }
        return _match
    })

    const trimmed = rendered.trim()
    if (!trimmed) return ''
    // Always preserve original extension unless the rendered result already ends with it (case-insensitive).
    if (ext && !trimmed.toLowerCase().endsWith(ext.toLowerCase())) {
        return `${trimmed}${ext}`
    }
    return trimmed
}

/**
 * Plans single or batch renames, checking filename validity and case-insensitive
 * collisions both within the batch and against existing sibling names in the folder.
 */
export function buildRenamePlan(options: {
    readonly items: readonly RenameCandidateItem[]
    readonly mode: 'single' | 'template'
    readonly singleBaseName?: string
    readonly template?: string
    readonly startNumber?: number
    readonly existingSiblingNames?: readonly string[]
}): RenamePlanResult {
    const {
        items,
        mode,
        singleBaseName = '',
        template = '{name}_{index:000}',
        startNumber = 1,
        existingSiblingNames = [],
    } = options

    const selectedOldLower = new Set(items.map(i => i.fileName.toLowerCase()))
    const externalLower = new Set(
        existingSiblingNames
            .map(n => n.toLowerCase())
            .filter(lower => !selectedOldLower.has(lower)),
    )

    const proposed = items.map((item, idx) => {
        if (mode === 'single') {
            const { ext } = splitFileName(item.fileName)
            const cleaned = singleBaseName.trim()
            const full = cleaned
                ? (ext && !cleaned.toLowerCase().endsWith(ext.toLowerCase()) ? `${cleaned}${ext}` : cleaned)
                : ''
            return { item, newFileName: full }
        }
        return {
            item,
            newFileName: renderRenameTemplate(template, item, idx, startNumber),
        }
    })

    // Detect case-insensitive duplicates inside the batch.
    const counts = new Map<string, number>()
    for (const entry of proposed) {
        const key = entry.newFileName.toLowerCase()
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
    }

    const rows: RenamePreviewRow[] = proposed.map(({ item, newFileName }) => {
        const unchanged = newFileName === item.fileName
        let error = validateFileName(newFileName)
        const lower = newFileName.toLowerCase()
        if (!error && (counts.get(lower) ?? 0) > 1) {
            error = '일괄 변경 결과에 중복되는 파일 이름이 있어요.'
        }
        if (!error && !unchanged && externalLower.has(lower)) {
            error = '같은 폴더에 이미 존재하는 파일 이름이에요.'
        }
        return {
            imageId: item.id,
            oldFileName: item.fileName,
            newFileName,
            unchanged,
            error,
        }
    })

    const errorCount = rows.filter(r => r.error !== null).length
    const specs: FileRenameSpec[] = rows
        .filter(r => r.error === null && !r.unchanged)
        .map(r => ({ imageId: r.imageId, newFileName: r.newFileName }))

    return {
        rows,
        specs,
        valid: errorCount === 0 && specs.length > 0,
        errorCount,
    }
}
