/**
 * Pure JSON export/import codec for Presets & Characters (Phase 7, Ctrl+I / Ctrl+E).
 *
 * Dependencies: domain/workbench/{types,folder-tree,prompt-flow}.ts only.
 * Why: validates imported JSON strictly, rejects prototype pollution or oversized payloads,
 * always allocates fresh IDs on import (never silently overwrites existing items), and
 * normalizes folder paths safely before disk creation.
 */

import { normalizeLibraryFolderPath } from './folder-tree'
import { parsePromptToFlow, serializeOwnFlow } from './prompt-flow'
import {
    DEFAULT_LIBRARY_FOLDER_NAME,
    type PromptFlowEntry,
    type PromptPresetRecord,
    type UcFlowEntry,
    type WorkbenchCharacterRecord,
} from './types'

export const LIBRARY_JSON_SCHEMA_VERSION = 1 as const
export const MAX_LIBRARY_IMPORT_BYTES = 5 * 1024 * 1024
export const MAX_LIBRARY_IMPORT_ITEMS = 1_000

export type LibraryItemKind = 'preset' | 'character'

export interface ExportedPresetItem {
    readonly name: string
    readonly folder: string
    readonly prompt: string
    readonly uc: string
}

export interface ExportedCharacterItem {
    readonly name: string
    readonly folder: string
    readonly prompt: string
    readonly uc: string
    readonly precise?: boolean
    readonly preciseStrength?: number
}

export interface LibraryExportBundle<K extends LibraryItemKind> {
    readonly schemaVersion: typeof LIBRARY_JSON_SCHEMA_VERSION
    readonly kind: K
    readonly exportedAt: string
    readonly items: K extends 'preset' ? readonly ExportedPresetItem[] : readonly ExportedCharacterItem[]
}

export interface LibraryImportResult<T> {
    readonly ok: true
    readonly items: readonly T[]
    readonly folders: readonly string[]
    readonly skippedCount: number
}

export interface LibraryImportFailure {
    readonly ok: false
    readonly reason: string
}

export function serializePresetsToJson(
    presets: readonly PromptPresetRecord[],
    nowIso = new Date().toISOString(),
): string {
    const bundle: LibraryExportBundle<'preset'> = {
        schemaVersion: LIBRARY_JSON_SCHEMA_VERSION,
        kind: 'preset',
        exportedAt: nowIso,
        items: presets.map(preset => ({
            name: preset.name,
            folder: preset.folder || DEFAULT_LIBRARY_FOLDER_NAME,
            prompt: preset.prompt,
            uc: preset.uc,
        })),
    }
    return JSON.stringify(bundle, null, 2)
}

export function serializeCharactersToJson(
    characters: readonly WorkbenchCharacterRecord[],
    nowIso = new Date().toISOString(),
): string {
    const bundle: LibraryExportBundle<'character'> = {
        schemaVersion: LIBRARY_JSON_SCHEMA_VERSION,
        kind: 'character',
        exportedAt: nowIso,
        items: characters.map(char => ({
            name: char.name,
            folder: char.folder || DEFAULT_LIBRARY_FOLDER_NAME,
            prompt: char.prompt || serializeOwnFlow(char.flow),
            uc: char.uc || serializeOwnFlow(char.ucFlow),
            precise: char.precise,
            preciseStrength: char.preciseStrength,
        })),
    }
    return JSON.stringify(bundle, null, 2)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
}

function safeReadString(record: Record<string, unknown>, key: string): string | null {
    if (!Object.prototype.hasOwnProperty.call(record, key)) return null
    const val = record[key]
    return typeof val === 'string' ? val : null
}

function extractRawItems(
    rawJson: string,
    expectedKind: LibraryItemKind,
): { readonly ok: true; readonly rawItems: readonly unknown[] } | LibraryImportFailure {
    if (rawJson.length > MAX_LIBRARY_IMPORT_BYTES) {
        return { ok: false, reason: 'JSON 파일이 너무 커요(최대 5MB).' }
    }
    let parsed: unknown
    try {
        parsed = JSON.parse(rawJson)
    } catch {
        return { ok: false, reason: '올바른 JSON 파일이 아니에요.' }
    }

    if (Array.isArray(parsed)) {
        if (parsed.length > MAX_LIBRARY_IMPORT_ITEMS) {
            return { ok: false, reason: `한 번에 최대 ${MAX_LIBRARY_IMPORT_ITEMS}개까지 가져올 수 있어요.` }
        }
        return { ok: true, rawItems: parsed }
    }

    if (isPlainRecord(parsed) && Array.isArray(parsed.items)) {
        const declaredKind = safeReadString(parsed, 'kind')
        if (declaredKind && declaredKind !== expectedKind) {
            const label = declaredKind === 'preset' ? '프리셋' : declaredKind === 'character' ? '캐릭터' : declaredKind
            return { ok: false, reason: `이 파일은 ${label} 내보내기 파일이에요.` }
        }
        if (parsed.items.length > MAX_LIBRARY_IMPORT_ITEMS) {
            return { ok: false, reason: `한 번에 최대 ${MAX_LIBRARY_IMPORT_ITEMS}개까지 가져올 수 있어요.` }
        }
        return { ok: true, rawItems: parsed.items }
    }

    return { ok: false, reason: '가져올 목록(배열 또는 items 필드)을 찾지 못했어요.' }
}

export function parseImportedPresetsJson(input: {
    readonly rawJson: string
    readonly createId: () => string
    readonly nowIso?: string
}): LibraryImportResult<PromptPresetRecord> | LibraryImportFailure {
    const extracted = extractRawItems(input.rawJson, 'preset')
    if (!extracted.ok) return extracted

    const nowIso = input.nowIso ?? new Date().toISOString()
    const items: PromptPresetRecord[] = []
    const folderSet = new Set<string>()
    let skippedCount = 0

    for (const raw of extracted.rawItems) {
        if (!isPlainRecord(raw)) {
            skippedCount += 1
            continue
        }
        const rawName = (safeReadString(raw, 'name') ?? '').trim()
        const prompt = safeReadString(raw, 'prompt') ?? ''
        const uc = safeReadString(raw, 'uc') ?? safeReadString(raw, 'negative') ?? ''
        if (!rawName && !prompt.trim()) {
            skippedCount += 1
            continue
        }
        const rawFolder = safeReadString(raw, 'folder') ?? ''
        const normalizedFolder = rawFolder.trim()
            ? (normalizeLibraryFolderPath(rawFolder) ?? DEFAULT_LIBRARY_FOLDER_NAME)
            : DEFAULT_LIBRARY_FOLDER_NAME
        folderSet.add(normalizedFolder)

        items.push({
            id: input.createId(),
            folder: normalizedFolder,
            name: rawName || '가져온 프리셋',
            prompt,
            uc,
            createdAt: nowIso,
            updatedAt: nowIso,
        })
    }

    if (items.length === 0) {
        return { ok: false, reason: '가져올 수 있는 프리셋 항목이 없어요.' }
    }
    return {
        ok: true,
        items,
        folders: Array.from(folderSet),
        skippedCount,
    }
}

export function parseImportedCharactersJson(input: {
    readonly rawJson: string
    readonly createId: () => string
    readonly nowIso?: string
}): LibraryImportResult<WorkbenchCharacterRecord> | LibraryImportFailure {
    const extracted = extractRawItems(input.rawJson, 'character')
    if (!extracted.ok) return extracted

    const nowIso = input.nowIso ?? new Date().toISOString()
    const items: WorkbenchCharacterRecord[] = []
    const folderSet = new Set<string>()
    let skippedCount = 0

    for (const raw of extracted.rawItems) {
        if (!isPlainRecord(raw)) {
            skippedCount += 1
            continue
        }
        const rawName = (safeReadString(raw, 'name') ?? '').trim()
        const prompt = safeReadString(raw, 'prompt') ?? ''
        const uc = safeReadString(raw, 'uc') ?? safeReadString(raw, 'negative') ?? ''
        if (!rawName && !prompt.trim()) {
            skippedCount += 1
            continue
        }
        const rawFolder = safeReadString(raw, 'folder') ?? ''
        const normalizedFolder = rawFolder.trim()
            ? (normalizeLibraryFolderPath(rawFolder) ?? DEFAULT_LIBRARY_FOLDER_NAME)
            : DEFAULT_LIBRARY_FOLDER_NAME
        folderSet.add(normalizedFolder)

        const rawPreciseStrength = Object.prototype.hasOwnProperty.call(raw, 'preciseStrength')
            ? raw.preciseStrength
            : undefined
        const preciseStrength = typeof rawPreciseStrength === 'number' && Number.isFinite(rawPreciseStrength)
            ? Math.max(0, Math.min(5, Number(rawPreciseStrength.toFixed(2))))
            : 1

        const flow: PromptFlowEntry[] = prompt ? parsePromptToFlow(prompt) : []
        const ucFlow: UcFlowEntry[] = uc ? parsePromptToFlow(uc) : []

        items.push({
            id: input.createId(),
            folder: normalizedFolder,
            name: rawName || '가져온 캐릭터',
            prompt,
            uc,
            flow,
            ucFlow,
            ucUnpacked: [],
            cover: '',
            // Imported JSON does not carry local binary reference assets, so keep precise off until user attaches refs.
            precise: false,
            preciseStrength,
            refImages: [],
            createdAt: nowIso,
            updatedAt: nowIso,
        })
    }

    if (items.length === 0) {
        return { ok: false, reason: '가져올 수 있는 캐릭터 항목이 없어요.' }
    }
    return {
        ok: true,
        items,
        folders: Array.from(folderSet),
        skippedCount,
    }
}
