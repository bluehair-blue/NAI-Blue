import { describe, expect, it } from 'vitest'
import {
    allocateUniqueFolderPath,
    buildWorkbenchFolderTree,
    filterWorkbenchFolderRows,
    normalizeDiskPath,
    resolvePortableFolderRef,
    resolveVirtualFolderChain,
    sanitizeDiskFolderSegment,
    toPortableFolderRef,
} from '@/domain/workbench/folder-tree'

describe('domain/workbench/folder-tree', () => {
    it('sanitizes OS forbidden characters, trailing dots, Windows reserved names, and empty names', () => {
        expect(sanitizeDiskFolderSegment('포토부스: 나하린/1컷?').segment).toBe('포토부스_ 나하린_1컷_')
        expect(sanitizeDiskFolderSegment('CON').segment).toBe('CON_folder')
        expect(sanitizeDiskFolderSegment('CON.txt').segment).toBe('CON.txt_folder')
        expect(sanitizeDiskFolderSegment('nul.backup').segment).toBe('nul.backup_folder')
        expect(sanitizeDiskFolderSegment('a\u007fb').segment).toBe('a_b')
        expect(normalizeDiskPath('\\\\nas\\share\\output\\')).toBe('//nas/share/output')
        expect(sanitizeDiskFolderSegment('hello... ').segment).toBe('hello')
        expect(sanitizeDiskFolderSegment('   ').segment).toBe('untitled')
        expect(sanitizeDiskFolderSegment('정상 폴더').changed).toBe(false)
    })

    it('allocates case-insensitive unique paths and avoids pre-existing unrelated directories', () => {
        const occupied = new Set<string>()
        const existingUnrelated = new Set<string>(['e:/output/legacy'])

        const first = allocateUniqueFolderPath({
            baseDir: 'E:\\Output',
            segments: ['Legacy'],
            occupiedLowerPaths: occupied,
            existingUnrelatedLowerPaths: existingUnrelated,
        })
        expect(first.fullPath).toBe('E:/Output/Legacy-2')
        expect(first.renamed).toBe(true)

        const second = allocateUniqueFolderPath({
            baseDir: 'E:/Output',
            segments: ['legacy-2'],
            occupiedLowerPaths: occupied,
            existingUnrelatedLowerPaths: existingUnrelated,
        })
        expect(second.fullPath).toBe('E:/Output/legacy-2-2')
    })

    it('breaks parentId cycles safely when resolving virtual folder chains', () => {
        const map = new Map([
            ['a', { id: 'a', name: '폴더A', parentId: 'b' }],
            ['b', { id: 'b', name: '폴더B', parentId: 'a' }],
        ])
        const chain = resolveVirtualFolderChain('a', map)
        expect(chain).toEqual(['폴더B', '폴더A'])
    })

    it('builds parent-rooted folder trees with scene totals, chain merging, missing flags, and search filter', () => {
        const roots = buildWorkbenchFolderTree({
            registeredPaths: ['E:/Work/Assets/nais-output', 'E:/Work/Assets/empty-dir'],
            scenePaths: ['E:/Work/Assets/nais-output', 'E:/Work/Assets/nais-output', 'E:/Work/Assets/scenes'],
            missingPaths: new Set(['E:/Work/Assets/empty-dir']),
            rootMode: 'parent',
        })
        expect(roots.length).toBe(1)
        expect(roots[0].path).toBe('E:/Work/Assets')
        expect(roots[0].total).toBe(3)
        expect(roots[0].children.find(c => c.path === 'E:/Work/Assets/empty-dir')?.missing).toBe(true)

        const rows = filterWorkbenchFolderRows({
            roots,
            collapsedPaths: new Set(['E:/Work/Assets']),
            query: 'scenes',
        })
        // Search expands matching branch and hides non-matching siblings
        expect(rows.map(r => r.path)).toEqual(['E:/Work/Assets', 'E:/Work/Assets/scenes'])
        expect(rows[1].hit).toBe(true)
    })

    it('round-trips PortableFolderRef across desktop, QA, and Android roots', () => {
        const desktopRoots = {
            outputRoot: 'C:/Users/User/Pictures/NAI_Blue_Output',
            presetsRoot: 'C:/Users/User/Pictures/NAI_Blue_Library/Presets',
            charactersRoot: 'C:/Users/User/Pictures/NAI_Blue_Library/Characters',
        }
        const androidRoots = {
            outputRoot: '/data/user/0/blue.bluehair.naiblue/files/NAI_Blue_Output',
            presetsRoot: '/data/user/0/blue.bluehair.naiblue/files/NAI_Blue_Library/Presets',
            charactersRoot: '/data/user/0/blue.bluehair.naiblue/files/NAI_Blue_Library/Characters',
        }

        const rel = toPortableFolderRef('C:/Users/User/Pictures/NAI_Blue_Output/포토부스/나하린', desktopRoots)
        expect(rel).toEqual({ kind: 'relative', root: 'output', relPath: '포토부스/나하린' })
        expect(resolvePortableFolderRef(rel, androidRoots, { isMobile: true })).toEqual({
            path: '/data/user/0/blue.bluehair.naiblue/files/NAI_Blue_Output/포토부스/나하린',
            remapped: false,
        })

        const ext = toPortableFolderRef('D:/Work/CharA', desktopRoots)
        expect(ext).toEqual({ kind: 'external', originalPath: 'D:/Work/CharA', fallbackRelPath: 'imported/CharA' })
        // On Android, external desktop path remaps safely into AppData output root
        expect(resolvePortableFolderRef(ext, androidRoots, { isMobile: true })).toEqual({
            path: '/data/user/0/blue.bluehair.naiblue/files/NAI_Blue_Output/imported/CharA',
            remapped: true,
        })
        // On desktop with user confirmation, external path stays intact
        expect(resolvePortableFolderRef(ext, desktopRoots, { isMobile: false, keepExternalOriginal: true })).toEqual({
            path: 'D:/Work/CharA',
            remapped: false,
        })
    })
})
