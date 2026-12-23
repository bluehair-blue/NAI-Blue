/**
 * Real-disk folder normalization, tree projection, and portable path helpers (ADR-021 #2, #3, #7, #8, #9).
 *
 * Dependencies: domain/generation-folders.ts, domain/workbench/types.ts only.
 * Interacts with: 1.5.1 migration, folder tree UI (Phase 5/7), backup/restore (Phase 11).
 * Why: shares one cross-platform path-segment sanitizer, case-insensitive collision
 * allocator, tree builder (parent/drive roots + single-child chain merge), and
 * PortableFolderRef codec across desktop, QA, and Android runtimes.
 */

import { MAX_GENERATION_FOLDER_NAME_LENGTH } from '@/domain/generation-folders'
import type { PortableFolderRef } from './types'

const INVALID_SEGMENT_CHARS = /[<>:"/\\|?*\u0000-\u001F\u007F]/g
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i
const MAX_SAFE_PATH_LENGTH = 220

export interface NormalizedSegmentResult {
    readonly segment: string
    readonly changed: boolean
}

/**
 * Normalizes any virtual folder name into a safe cross-platform disk folder segment
 * matching `domain/generation-folders.ts` constraints (max 96 chars, no reserved names).
 */
export function sanitizeDiskFolderSegment(raw: string): NormalizedSegmentResult {
    const trimmed = String(raw ?? '').trim()
    let segment = trimmed
        .replace(INVALID_SEGMENT_CHARS, '_')
        .replace(/[. ]+$/g, '')
        .replace(/^[ ]+/g, '')

    if (!segment || segment === '.' || segment === '..') {
        segment = 'untitled'
    }
    if (WINDOWS_RESERVED_NAME.test(segment)) {
        segment = `${segment}_folder`
    }
    if (segment.length > MAX_GENERATION_FOLDER_NAME_LENGTH) {
        segment = segment.slice(0, MAX_GENERATION_FOLDER_NAME_LENGTH).replace(/[. ]+$/g, '') || 'untitled'
    }
    return {
        segment,
        changed: segment !== trimmed,
    }
}

/** Canonicalizes a disk path to forward slashes, uppercase Windows drive letter, preserving UNC `//` prefix. */
export function normalizeDiskPath(raw: string): string {
    const slashed = String(raw ?? '').trim().replace(/\\/g, '/')
    if (!slashed) return ''
    const isUnc = slashed.startsWith('//')
    const cleaned = isUnc
        ? '//' + slashed.slice(2).replace(/\/+/g, '/')
        : slashed.replace(/\/+/g, '/')
    if (/^[a-zA-Z]:\/?$/.test(cleaned)) {
        return cleaned[0].toUpperCase() + ':'
    }
    const withoutTrailing = cleaned === '//' ? '//' : cleaned.replace(/\/+$/, '')
    if (/^[a-zA-Z]:\//.test(withoutTrailing)) {
        return withoutTrailing[0].toUpperCase() + withoutTrailing.slice(1)
    }
    return withoutTrailing
}

export function joinDiskPath(base: string, ...segments: readonly string[]): string {
    const normalizedBase = normalizeDiskPath(base)
    const cleanSegments = segments
        .map(s => String(s ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
    if (!normalizedBase) return cleanSegments.join('/')
    if (cleanSegments.length === 0) return normalizedBase
    return `${normalizedBase}/${cleanSegments.join('/')}`
}

export function isPathUnder(folderPath: string, rootPath: string): boolean {
    const a = normalizeDiskPath(folderPath).toLowerCase()
    const b = normalizeDiskPath(rootPath).toLowerCase()
    if (!a || !b) return false
    return a === b || a.startsWith(`${b}/`)
}

const MAX_LIBRARY_FOLDER_DEPTH = 6

/**
 * Normalizes a slash-delimited library folder path (e.g. `그림체` or `그림체/수채화`).
 * Rejects backslashes, drive prefixes, leading/trailing slashes, `.` / `..`, reserved names
 * (sanitized per segment), and excessive depth. Returns null when invalid/empty.
 */
export function normalizeLibraryFolderPath(raw: string): string | null {
    const trimmed = String(raw ?? '').trim()
    if (!trimmed) return null
    if (trimmed.includes('\\')) return null
    if (/^[a-zA-Z]:/.test(trimmed)) return null
    if (trimmed.startsWith('/') || trimmed.endsWith('/')) return null

    const rawSegments = trimmed.split('/')
    if (rawSegments.length === 0 || rawSegments.length > MAX_LIBRARY_FOLDER_DEPTH) return null

    const cleanSegments: string[] = []
    for (const part of rawSegments) {
        const piece = part.trim()
        if (!piece || piece === '.' || piece === '..') return null
        if (piece.toLowerCase().startsWith('_tests')) return null
        const { segment } = sanitizeDiskFolderSegment(piece)
        if (!segment || segment === '.' || segment === '..') return null
        cleanSegments.push(segment)
    }
    return cleanSegments.join('/')
}

/** Returns all ancestor folder paths for a normalized nested folder (`a/b/c` -> `['a', 'a/b', 'a/b/c']`). */
export function expandLibraryFolderAncestors(normalizedFolder: string): string[] {
    const segments = normalizedFolder.split('/').filter(Boolean)
    const out: string[] = []
    for (let i = 0; i < segments.length; i++) {
        out.push(segments.slice(0, i + 1).join('/'))
    }
    return out
}

/** Segment-boundary prefix test so `부모2` never matches `부모`. */
export function isLibraryFolderOrDescendant(candidate: string, folder: string): boolean {
    const a = candidate.toLowerCase()
    const b = folder.toLowerCase()
    return a === b || a.startsWith(`${b}/`)
}

/** Rewrites a folder or descendant path when `oldFolder` is renamed to `newFolder`. */
export function rewriteLibraryFolderPrefix(candidate: string, oldFolder: string, newFolder: string): string {
    const a = candidate.toLowerCase()
    const b = oldFolder.toLowerCase()
    if (a === b) return newFolder
    if (a.startsWith(`${b}/`)) {
        return `${newFolder}${candidate.slice(oldFolder.length)}`
    }
    return candidate
}

/**
 * Allocates a collision-free child path under `baseDir` for a sequence of sanitized segments,
 * honoring Windows case-insensitive uniqueness, pre-existing unrelated directories, and
 * a 220-char path-length cap (flattening intermediate ancestors when exceeded).
 */
export function allocateUniqueFolderPath(input: {
    readonly baseDir: string
    readonly segments: readonly string[]
    readonly occupiedLowerPaths: Set<string>
    readonly existingUnrelatedLowerPaths?: ReadonlySet<string>
}): { readonly fullPath: string; readonly relativeSegments: readonly string[]; readonly renamed: boolean } {
    const base = normalizeDiskPath(input.baseDir)
    let relSegments = input.segments.map(s => sanitizeDiskFolderSegment(s).segment)
    if (relSegments.length === 0) relSegments = ['untitled']

    // Cap total path length to keep Windows MAX_PATH safe even without long-path registry enabled.
    let candidatePath = joinDiskPath(base, ...relSegments)
    let flattened = false
    if (candidatePath.length > MAX_SAFE_PATH_LENGTH && relSegments.length > 1) {
        const joinedLeaf = sanitizeDiskFolderSegment(relSegments.join('_')).segment
        const maxLeaf = Math.max(16, MAX_SAFE_PATH_LENGTH - base.length - 12)
        relSegments = [joinedLeaf.slice(0, maxLeaf).replace(/[. ]+$/g, '') || 'untitled']
        candidatePath = joinDiskPath(base, ...relSegments)
        flattened = true
    }

    const isTaken = (path: string): boolean => {
        const lower = path.toLowerCase()
        return input.occupiedLowerPaths.has(lower)
            || Boolean(input.existingUnrelatedLowerPaths?.has(lower))
    }

    let suffix = 1
    let finalSegments = [...relSegments]
    let finalPath = candidatePath
    while (isTaken(finalPath)) {
        suffix += 1
        const leaf = relSegments[relSegments.length - 1]
        const suffixStr = `-${suffix}`
        const trimmedLeaf = leaf.slice(0, Math.max(1, MAX_GENERATION_FOLDER_NAME_LENGTH - suffixStr.length))
        finalSegments = [...relSegments.slice(0, -1), `${trimmedLeaf}${suffixStr}`]
        finalPath = joinDiskPath(base, ...finalSegments)
    }

    input.occupiedLowerPaths.add(finalPath.toLowerCase())
    return {
        fullPath: finalPath,
        relativeSegments: finalSegments,
        renamed: flattened || suffix > 1,
    }
}

/**
 * Resolves a virtual ScenePreset `parentId` hierarchy into an ordered segment chain
 * with cycle protection (ADR-021 #3 Rule 4).
 */
export function resolveVirtualFolderChain(
    presetId: string,
    presetsById: ReadonlyMap<string, { readonly id: string; readonly name: string; readonly parentId?: string | null }>,
    rootSkipId?: string,
): readonly string[] {
    const chain: string[] = []
    const visited = new Set<string>()
    let cursor: string | null | undefined = presetId
    while (cursor && !visited.has(cursor)) {
        visited.add(cursor)
        if (cursor === rootSkipId) break
        const node = presetsById.get(cursor)
        if (!node) break
        chain.unshift(node.name)
        cursor = node.parentId
    }
    return chain
}

export interface WorkbenchFolderTreeNode {
    readonly path: string
    readonly names: readonly string[]
    readonly children: readonly WorkbenchFolderTreeNode[]
    readonly own: number
    readonly total: number
    readonly registered: boolean
    readonly drive: boolean
    readonly missing: boolean
    readonly hint?: string
}

export interface WorkbenchFolderTreeRow extends WorkbenchFolderTreeNode {
    readonly depth: number
    readonly open: boolean
    readonly branch: boolean
    readonly hit: boolean
}

interface MutableTreeNode {
    path: string
    names: string[]
    children: MutableTreeNode[]
    own: number
    total: number
    registered: boolean
    drive: boolean
    missing: boolean
    hint?: string
}

/**
 * Builds the folder tree from registered folder paths and scene folder paths ONLY
 * (zero arbitrary disk crawl, ADR-021 #7, matching `바탕/상태.js:folderTree`).
 */
export function buildWorkbenchFolderTree(input: {
    readonly registeredPaths: readonly string[]
    readonly scenePaths: readonly string[]
    readonly missingPaths?: ReadonlySet<string>
    readonly rootMode?: 'parent' | 'drive'
}): WorkbenchFolderTreeNode[] {
    const rootMode = input.rootMode ?? 'parent'
    const missingLower = new Set(
        Array.from(input.missingPaths ?? []).map(p => normalizeDiskPath(p).toLowerCase()),
    )

    const registeredSet = new Set<string>()
    const canonicalByLower = new Map<string, string>()
    const registerPath = (raw: string): string | null => {
        const norm = normalizeDiskPath(raw)
        if (!norm) return null
        const lower = norm.toLowerCase()
        const existing = canonicalByLower.get(lower)
        if (existing) {
            registeredSet.add(existing)
            return existing
        }
        canonicalByLower.set(lower, norm)
        registeredSet.add(norm)
        return norm
    }

    for (const p of input.registeredPaths) registerPath(p)
    const normalizedScenePaths: string[] = []
    for (const p of input.scenePaths) {
        const norm = registerPath(p)
        if (norm) normalizedScenePaths.push(norm)
    }

    const top: MutableTreeNode = {
        path: '',
        names: [],
        children: [],
        own: 0,
        total: 0,
        registered: false,
        drive: false,
        missing: false,
    }
    const nodes = new Map<string, MutableTreeNode>()

    for (const path of [...registeredSet].sort((a, b) => a.localeCompare(b))) {
        let parent = top
        const parts = path.split('/').filter(Boolean)
        const leadingSlash = path.startsWith('/')
        parts.forEach((name, index) => {
            const here = (leadingSlash ? '/' : '') + parts.slice(0, index + 1).join('/')
            const key = here.toLowerCase()
            let node = nodes.get(key)
            if (!node) {
                node = {
                    path: here,
                    names: [name],
                    children: [],
                    own: 0,
                    total: 0,
                    registered: registeredSet.has(here),
                    drive: index === 0 && /^[A-Z]:$/i.test(name),
                    missing: missingLower.has(key),
                }
                nodes.set(key, node)
                parent.children.push(node)
            }
            parent = node
        })
    }

    for (const scenePath of normalizedScenePaths) {
        const node = nodes.get(scenePath.toLowerCase())
        if (node) node.own += 1
    }

    const computeTotal = (node: MutableTreeNode): number => {
        node.total = node.own + node.children.reduce((sum, child) => sum + computeTotal(child), 0)
        return node.total
    }
    top.children.forEach(computeTotal)

    const mergeSingleChains = (node: MutableTreeNode, keep: boolean): MutableTreeNode => {
        while (!keep && !node.drive && node.children.length === 1 && !node.registered) {
            const child = node.children[0]
            node.path = child.path
            node.names = [...node.names, ...child.names]
            node.children = child.children
            node.own = child.own
            node.registered = child.registered
            node.missing = child.missing
        }
        node.children.forEach(child => mergeSingleChains(child, false))
        return node
    }

    let roots = top.children
    if (rootMode === 'parent') {
        const found = new Set<MutableTreeNode>()
        const collect = (node: MutableTreeNode, parent: MutableTreeNode | null): void => {
            if (node.registered) {
                found.add(parent ?? node)
            } else {
                node.children.forEach(child => collect(child, node))
            }
        }
        top.children.forEach(node => collect(node, null))
        roots = [...found]
        for (const node of roots) {
            const parentParts = node.path.split('/').slice(0, -1)
            if (parentParts.length > 0) {
                node.hint = parentParts.join('\\')
            }
        }
    }

    return roots.map(root => mergeSingleChains(root, true))
}

/** Flattens a folder tree into display rows with search filtering and collapse state. */
export function filterWorkbenchFolderRows(input: {
    readonly roots: readonly WorkbenchFolderTreeNode[]
    readonly collapsedPaths: ReadonlySet<string>
    readonly query?: string
    readonly expandAll?: boolean
}): WorkbenchFolderTreeRow[] {
    const needle = (input.query ?? '').trim().toLowerCase()
    const collapsedLower = new Set(Array.from(input.collapsedPaths).map(p => normalizeDiskPath(p).toLowerCase()))
    const rows: WorkbenchFolderTreeRow[] = []

    const matches = (node: WorkbenchFolderTreeNode): boolean =>
        node.names.some(name => name.toLowerCase().includes(needle))
    const keep = (node: WorkbenchFolderTreeNode): boolean =>
        !needle || matches(node) || node.children.some(keep)

    const walk = (node: WorkbenchFolderTreeNode, depth: number): void => {
        if (!keep(node)) return
        const open = needle || input.expandAll ? true : !collapsedLower.has(normalizeDiskPath(node.path).toLowerCase())
        rows.push({
            ...node,
            depth,
            open,
            branch: node.children.some(keep),
            hit: Boolean(needle) && matches(node),
        })
        if (open) {
            node.children.forEach(child => walk(child, depth + 1))
        }
    }

    input.roots.forEach(root => walk(root, 0))
    return rows
}

export interface PortableRootsConfig {
    readonly outputRoot: string
    readonly presetsRoot: string
    readonly charactersRoot: string
}

/** Serializes a live disk path into a PortableFolderRef for backup export (ADR-021 #9). */
export function toPortableFolderRef(
    diskPath: string,
    roots: PortableRootsConfig,
): PortableFolderRef {
    const norm = normalizeDiskPath(diskPath)
    const checkRoot = (
        rootKind: 'output' | 'presets' | 'characters',
        rootPath: string,
    ): PortableFolderRef | null => {
        const normRoot = normalizeDiskPath(rootPath)
        if (!normRoot || !isPathUnder(norm, normRoot)) return null
        const rel = norm.length === normRoot.length ? '' : norm.slice(normRoot.length + 1)
        return { kind: 'relative', root: rootKind, relPath: rel }
    }

    const fromOutput = checkRoot('output', roots.outputRoot)
    if (fromOutput) return fromOutput
    const fromPresets = checkRoot('presets', roots.presetsRoot)
    if (fromPresets) return fromPresets
    const fromChars = checkRoot('characters', roots.charactersRoot)
    if (fromChars) return fromChars

    const leafName = sanitizeDiskFolderSegment(norm.split('/').pop() || 'imported').segment
    return {
        kind: 'external',
        originalPath: norm,
        fallbackRelPath: `imported/${leafName}`,
    }
}

/** Resolves a PortableFolderRef onto the target device's storage roots (ADR-021 #8 & #9). */
export function resolvePortableFolderRef(
    ref: PortableFolderRef,
    targetRoots: PortableRootsConfig,
    options: {
        readonly isMobile: boolean
        readonly keepExternalOriginal?: boolean
        readonly occupiedLowerPaths?: Set<string>
    },
): { readonly path: string; readonly remapped: boolean } {
    if (ref.kind === 'relative') {
        const base = ref.root === 'output'
            ? targetRoots.outputRoot
            : ref.root === 'presets'
                ? targetRoots.presetsRoot
                : targetRoots.charactersRoot
        const segments = ref.relPath.split('/').filter(Boolean).map(s => sanitizeDiskFolderSegment(s).segment)
        return {
            path: joinDiskPath(base, ...segments),
            remapped: false,
        }
    }

    if (!options.isMobile && options.keepExternalOriginal) {
        return {
            path: normalizeDiskPath(ref.originalPath),
            remapped: false,
        }
    }

    const segments = ref.fallbackRelPath.split('/').filter(Boolean)
    if (options.occupiedLowerPaths) {
        const allocated = allocateUniqueFolderPath({
            baseDir: targetRoots.outputRoot,
            segments,
            occupiedLowerPaths: options.occupiedLowerPaths,
        })
        return { path: allocated.fullPath, remapped: true }
    }

    return {
        path: joinDiskPath(targetRoots.outputRoot, ...segments.map(s => sanitizeDiskFolderSegment(s).segment)),
        remapped: true,
    }
}

/** Choices for a folder drop-down. The item's own folder is always listed, even when only its letter case differs. */
export function folderSelectOptions(
    folderNames: readonly string[],
    current: string,
): readonly { readonly value: string; readonly label: string }[] {
    const names = folderNames.includes(current) ? folderNames : [current, ...folderNames]
    return names.filter(Boolean).map(name => ({ value: name, label: name }))
}
