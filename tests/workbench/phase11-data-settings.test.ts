import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryImageIndexAdapter } from '@/adapters/image-index/memory-image-index'
import {
    applyKeymapOverride,
    evaluateSwapEligibility,
    resolveKeymap,
} from '@/domain/shortcuts/conflicts'
import {
    buildDataSectionUrl,
    buildSettingsSectionUrl,
    parseDataSection,
    parseSettingsSection,
} from '@/domain/workbench/section-routes'
import {
    computeFolderDepth,
    daysRemainingUntilExpiry,
    filterTrashRows,
    nextTrashFilter,
    sortTrashRowsForRestore,
    type UnifiedTrashRow,
} from '@/domain/workbench/trash-ordering'
import { projectStoreForBackup } from '@/lib/backup-projection'
import {
    clampPromptFontSize,
    normalizePersistedSettingsState,
    useSettingsStore,
} from '@/stores/settings-store'
import {
    describeActiveBlockingWork,
    executeGuardedRestore,
    isRestoreInProgress,
    runPostRestoreThreeLayerSync,
} from '@/services/backup/backup-restore-coordinator'
import { smartToolsRuntime } from '@/services/smart-tools-runtime'

describe('Phase 11 shortcut swap safety & order independence', () => {
    it('swaps two customizable actions in the same block cleanly regardless of declaration order', () => {
        // gallery.toggleView ('V') and gallery.toggleMode ('I') are in the same block
        const eligibility = evaluateSwapEligibility({}, 'gallery.toggleMode', 'V')
        expect(eligibility.canSwap).toBe(true)
        expect(eligibility.targetActionId).toBe('gallery.toggleView')

        const result = applyKeymapOverride({}, 'gallery.toggleMode', 'V', 'swap')
        expect(result.ok).toBe(true)
        const resolved = resolveKeymap(result.overrides)
        expect(resolved.bindings['gallery.toggleMode']).toBe('V')
        expect(resolved.bindings['gallery.toggleView']).toBe('I')
    })

    it('rejects cross-scope swap when target requires modifier (block bare key -> zone-jump)', () => {
        // gallery.toggleMode has bare 'I'; trying to assign Alt+A (zone.left) with swap
        // would push bare 'I' onto zone.left which requires Ctrl/Alt/F1-F12.
        const eligibility = evaluateSwapEligibility({}, 'gallery.toggleMode', 'Alt+A')
        expect(eligibility.canSwap).toBe(false)
        expect(eligibility.reason).toBeTruthy()

        // Fallback applyKeymapOverride unassigns zone.left rather than assigning invalid bare 'I'
        const result = applyKeymapOverride({}, 'gallery.toggleMode', 'Alt+A', 'swap')
        const resolved = resolveKeymap(result.overrides)
        expect(resolved.bindings['gallery.toggleMode']).toBe('Alt+A')
        expect(resolved.bindings['zone.left']).toBeNull()
    })

    it('rejects swap when the source action is currently unassigned (null)', () => {
        const overrides = { 'gallery.toggleMode': null }
        const eligibility = evaluateSwapEligibility(overrides, 'gallery.toggleMode', 'V')
        expect(eligibility.canSwap).toBe(false)
        expect(eligibility.reason).toContain('기존 키')
    })

    it('rejects swap when a single chord collides with multiple actions simultaneously', () => {
        // Giving global.help ('F1') a key that collides across two different block actions (e.g. Ctrl+E used in lib.export & data.export)
        const eligibility = evaluateSwapEligibility({}, 'global.help', 'Ctrl+E')
        expect(eligibility.canSwap).toBe(false)
        expect(eligibility.reason).toContain('동시에 겹쳐')
    })
})

describe('Phase 11 section deep-link routing & query preservation', () => {
    it('parses canonical and legacy settings section aliases safely', () => {
        expect(parseSettingsSection(null)).toBe('general')
        expect(parseSettingsSection('api')).toBe('account')
        expect(parseSettingsSection('appearance')).toBe('display')
        expect(parseSettingsSection('look')).toBe('display')
        expect(parseSettingsSection('paths')).toBe('storage')
        expect(parseSettingsSection('keys')).toBe('shortcuts')
        expect(parseSettingsSection('unknown')).toBe('general')
    })

    it('parses canonical and legacy data section aliases safely', () => {
        expect(parseDataSection(null)).toBe('trash')
        expect(parseDataSection('metadata')).toBe('info')
        expect(parseDataSection('agent')).toBe('agents')
        expect(parseDataSection('diagnostics')).toBe('logs')
        expect(parseDataSection('backup')).toBe('backup')
        expect(parseDataSection('unknown')).toBe('trash')
    })

    it('preserves ?backend=mock when building deep-link URLs', () => {
        expect(buildSettingsSectionUrl('account', '?backend=mock')).toBe('/settings?backend=mock&section=account')
        expect(buildSettingsSectionUrl('general', '?backend=mock')).toBe('/settings?backend=mock')
        expect(buildDataSectionUrl('backup', '?backend=mock')).toBe('/data?backend=mock&section=backup')
        expect(buildDataSectionUrl('trash', '?backend=mock')).toBe('/data?backend=mock')
    })
})

describe('Phase 11 dead settings wiring & retired field cleanup', () => {
    it('clamps promptFontSize to [12, 24] and updates settings store', () => {
        expect(clampPromptFontSize(8)).toBe(12)
        expect(clampPromptFontSize(36)).toBe(24)
        expect(clampPromptFontSize(17.6)).toBe(18)
        useSettingsStore.getState().setPromptFontSize(20)
        expect(useSettingsStore.getState().promptFontSize).toBe(20)
        useSettingsStore.getState().setPromptFontSize(14)
    })

    it('forces sceneSubfoldersEnabled=false and strips geminiApiKey on normalize & backup projection', () => {
        const normalized = normalizePersistedSettingsState({
            sceneSubfoldersEnabled: true,
            geminiApiKey: 'AIza-secret-legacy-key',
            remoteTagAutocompleteEnabled: false,
        })
        expect(normalized.sceneSubfoldersEnabled).toBe(false)
        expect(normalized.geminiApiKey).toBe('')
        expect(normalized.remoteTagAutocompleteEnabled).toBe(false)

        const projected = projectStoreForBackup(
            'nai-blue-settings',
            {
                state: {
                    savePath: 'NAI_Blue_Output',
                    geminiApiKey: 'AIza-secret-legacy-key',
                },
                version: 0,
            },
            'export',
        )
        expect(projected.sanitized).toBe(true)
        expect((projected.payload as { state: Record<string, unknown> }).state.geminiApiKey).toBe('')
    })
})

describe('Phase 11 trash parent-first restore ordering & filtering', () => {
    const sampleRows: UnifiedTrashRow[] = [
        {
            id: 'img-1',
            source: 'store',
            sourceId: 'img-1',
            kind: 'image',
            kindLabel: '이미지',
            title: 'shot.png',
            location: 'a/b',
            deletedAt: 100,
            expiresAt: 100 + 86_400_000 * 10,
            folderDepth: 0,
        },
        {
            id: 'folder-deep',
            source: 'store',
            sourceId: 'folder-deep',
            kind: 'folder',
            kindLabel: '폴더',
            title: 'child',
            location: 'root/parent/child',
            deletedAt: 50,
            expiresAt: 50 + 86_400_000 * 10,
            folderDepth: computeFolderDepth('root/parent/child'),
        },
        {
            id: 'scene-1',
            source: 'store',
            sourceId: 'scene-1',
            kind: 'scene',
            kindLabel: '씬',
            title: 'rooftop',
            location: 'root',
            deletedAt: 70,
            expiresAt: 70 + 86_400_000 * 10,
            folderDepth: 0,
        },
        {
            id: 'folder-shallow',
            source: 'store',
            sourceId: 'folder-shallow',
            kind: 'folder',
            kindLabel: '폴더',
            title: 'root',
            location: 'root',
            deletedAt: 80,
            expiresAt: 80 + 86_400_000 * 10,
            folderDepth: computeFolderDepth('root'),
        },
        {
            id: 'preset-1',
            source: 'store',
            sourceId: 'preset-1',
            kind: 'preset',
            kindLabel: '프리셋',
            title: 'watercolor',
            location: 'styles',
            deletedAt: 60,
            expiresAt: 60 + 86_400_000 * 10,
            folderDepth: 0,
        },
        {
            id: 'char-1',
            source: 'store',
            sourceId: 'char-1',
            kind: 'character',
            kindLabel: '캐릭터',
            title: 'hana',
            location: 'cast',
            deletedAt: 65,
            expiresAt: 65 + 86_400_000 * 10,
            folderDepth: 0,
        },
    ]

    it('restores folders shallowest-first, then scene, preset, character, image', () => {
        const ordered = sortTrashRowsForRestore(sampleRows)
        expect(ordered.map(r => r.id)).toEqual([
            'folder-shallow',
            'folder-deep',
            'scene-1',
            'preset-1',
            'char-1',
            'img-1',
        ])
    })

    it('filters and cycles trash filters accurately and computes 30-day countdown', () => {
        expect(filterTrashRows(sampleRows, 'all')).toHaveLength(6)
        expect(filterTrashRows(sampleRows, 'folder')).toHaveLength(2)
        expect(nextTrashFilter('all')).toBe('image')
        expect(nextTrashFilter('character')).toBe('all')
        expect(daysRemainingUntilExpiry(1000 + 86_400_000 * 5, 1000)).toBe(5)
        expect(daysRemainingUntilExpiry(500, 1000)).toBe(0)
    })
})

describe('Phase 11 thumbnail cache clear & backup restore guard', () => {
    beforeEach(() => {
        vi.restoreAllMocks()
    })

    it('clears cached thumbnails while preserving annotations and originals in MemoryImageIndexAdapter', async () => {
        const index = new MemoryImageIndexAdapter()
        await index.upsertRecords([{
            id: 'img-cache-1',
            folderId: 'f-1',
            filePath: '/tmp/shot-1.png',
            fileName: 'shot-1.png',
            fileSize: 1024,
            mtimeMs: 1000,
            createdAt: 1000,
            sceneIds: ['scene-1'],
            favorite: true,
        }])
        await index.ensureThumbnails(['img-cache-1'], 480, 0)

        const beforeStats = await index.getCacheStats()
        expect(beforeStats.itemCount).toBe(1)
        expect(beforeStats.totalBytes).toBeGreaterThan(0)

        const cleared = await index.clearThumbnailCache()
        expect(cleared.itemCount).toBe(0)
        expect(cleared.totalBytes).toBe(0)
        expect(cleared.evictedCount).toBe(1)

        const page = await index.queryPage({ folderId: 'f-1', sortBy: 'created_desc', page: 0, pageSize: 20 })
        expect(page.items).toHaveLength(1)
        expect(page.items[0].favorite).toBe(true)
        expect(page.items[0].thumbPath).toBeNull()
    })

    it('enforces re-entrant restore lock during executeGuardedRestore', async () => {
        expect(isRestoreInProgress()).toBe(false)
        let lockObservedInside = false
        let blockingObservedInside: ReturnType<typeof describeActiveBlockingWork> = null

        const result = await executeGuardedRestore(async () => {
            lockObservedInside = isRestoreInProgress()
            blockingObservedInside = describeActiveBlockingWork()
            return { restored: [], failed: [] }
        })

        expect(result.blockedReason).toBeNull()
        expect(lockObservedInside).toBe(true)
        expect(blockingObservedInside).toContain('복원')
        expect(isRestoreInProgress()).toBe(false)
    })

    it('skips legacy migration resets on single-store restore while applying them on full legacy restore', async () => {
        const single = await runPostRestoreThreeLayerSync(['nai-blue-settings'], { scope: 'single-store' })
        expect(single.workbenchMigrationReset).toBe(false)
        expect(single.imageIndexMigrationReset).toBe(false)

        const fullLegacy = await runPostRestoreThreeLayerSync(['nai-blue-scenes', 'nai-blue-settings'], { scope: 'full' })
        expect(fullLegacy.workbenchMigrationReset).toBe(true)
        expect(fullLegacy.imageIndexMigrationReset).toBe(true)
    })

    it('blocks restore when smartToolsRuntime reports an active tool', () => {
        const spy = vi.spyOn(smartToolsRuntime, 'getSnapshot').mockReturnValue({
            ...smartToolsRuntime.getSnapshot(),
            busyToolId: 'upscale',
        })
        try {
            expect(describeActiveBlockingWork()).toContain('스마트 툴')
        } finally {
            spy.mockRestore()
        }
    })
})
