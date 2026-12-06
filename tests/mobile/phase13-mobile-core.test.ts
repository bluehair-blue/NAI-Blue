import { describe, expect, it, vi } from 'vitest'

import {
    applyExportFilenamePrefix,
    chunkGalleryExportItems,
    computeUniqueGalleryFilename,
    describeGalleryExportErrorCode,
    GALLERY_EXPORT_CHUNK_SIZE,
    getAllowedImageExtension,
    inferGalleryMimeType,
    MAX_GALLERY_FILENAME_BYTES,
    MAX_GALLERY_SUBDIR_BYTES,
    sanitizeAlbumSubdir,
    sanitizeGalleryDisplayName,
    stripDuplicateNumberSuffix,
    summarizeGalleryExportResult,
    utf8ByteLength,
} from '@/domain/mobile/gallery-export'
import {
    DOUBLE_BACK_EXIT_WINDOW_MS,
    MobileBackStackController,
} from '@/domain/mobile/back-stack'
import {
    beginSystemDialog,
    buildPauseNotificationSpec,
    canDispatchMobileRequest,
    canResumeMobileFromBanner,
    clearManualPause,
    createInitialMobileForegroundState,
    dismissReturnBanner,
    endSystemDialog,
    handleEnterBackground,
    handleReturnForeground,
    recordManualPause,
    recordPendingMobileIntent,
    rehydrateMobileForegroundState,
    serializeMobileForegroundState,
    settlePendingMobileIntent,
    shouldKeepMobileScreenOn,
    tryBeginMobileDispatchIntent,
} from '@/domain/mobile/foreground-guard'
import {
    MobileForegroundCoordinator,
    type RegisteredMobileRunner,
} from '@/services/mobile/mobile-foreground-coordinator'
import type { AndroidLifecycleEvent } from '@/platform/android-mobile-bridge'

describe('Phase 13A mobile gallery export domain', () => {
    it('numbers duplicates cleanly without nesting (2) (2) and preserves 4-digit years like (2024)', () => {
        expect(stripDuplicateNumberSuffix('봄_화보 (2)')).toBe('봄_화보')
        expect(stripDuplicateNumberSuffix('trip (2024)')).toBe('trip (2024)')
        expect(computeUniqueGalleryFilename('shot.png', [])).toEqual({
            savedName: 'shot.png',
            wasDuplicate: false,
        })
        expect(computeUniqueGalleryFilename('shot.png', ['shot.png'])).toEqual({
            savedName: 'shot (2).png',
            wasDuplicate: true,
        })
        expect(
            computeUniqueGalleryFilename('shot (2).png', ['shot.png', 'shot (2).png']),
        ).toEqual({
            savedName: 'shot (3).png',
            wasDuplicate: true,
        })
        expect(computeUniqueGalleryFilename('SHOT.PNG', ['shot.png'])).toEqual({
            savedName: 'SHOT (2).PNG',
            wasDuplicate: true,
        })
        expect(computeUniqueGalleryFilename('trip (2024).png', ['trip (2024).png'])).toEqual({
            savedName: 'trip (2024) (2).png',
            wasDuplicate: true,
        })
    })

    it('sanitizes album subdirs, filenames, UTF-8 byte limits, middle "..", control chars, and invalid chunkSize', () => {
        expect(sanitizeAlbumSubdir('../escape/봄 화보//')).toBe('escape/봄 화보')
        expect(sanitizeAlbumSubdir('   ')).toBeNull()
        expect(sanitizeGalleryDisplayName('bad:name?.webp')).toBe('bad_name_.webp')
        expect(sanitizeGalleryDisplayName('noext')).toBe('noext.png')
        expect(sanitizeGalleryDisplayName('a..b.png')).toBe('a.b.png')
        expect(sanitizeGalleryDisplayName('ctrl\x7fname.png')).toBe('ctrl_name.png')
        expect(sanitizeGalleryDisplayName('...')).toBe('image.png')
        expect(sanitizeGalleryDisplayName('renamed_only', '.webp')).toBe('renamed_only.webp')
        expect(getAllowedImageExtension('photo.WEBP')).toBe('.webp')
        expect(applyExportFilenamePrefix('shot.png', '2026-12-06')).toBe('2026-12-06_shot.png')
        expect(applyExportFilenamePrefix('shot.webp', '2026-12-06')).toBe('2026-12-06_shot.webp')
        expect(inferGalleryMimeType('a.WEBP')).toBe('image/webp')
        expect(inferGalleryMimeType('a.jpg')).toBe('image/jpeg')

        // UTF-8 byte limit alignment with Rust (180 bytes filename, 120 bytes album subdir)
        const longKorean = `${'가'.repeat(70)}.png`
        const sanitizedLong = sanitizeGalleryDisplayName(longKorean)
        expect(utf8ByteLength(sanitizedLong)).toBeLessThanOrEqual(MAX_GALLERY_FILENAME_BYTES)
        expect(sanitizedLong.endsWith('.png')).toBe(true)

        const prefixedLong = applyExportFilenamePrefix(`${'나'.repeat(65)}.webp`, '봄화보')
        expect(utf8ByteLength(prefixedLong)).toBeLessThanOrEqual(MAX_GALLERY_FILENAME_BYTES)
        expect(prefixedLong.endsWith('.webp')).toBe(true)

        const longSubdir = sanitizeAlbumSubdir(`${'다'.repeat(50)}/${'라'.repeat(50)}`)
        expect(longSubdir).not.toBeNull()
        expect(utf8ByteLength(longSubdir ?? '')).toBeLessThanOrEqual(MAX_GALLERY_SUBDIR_BYTES)

        // Chunking with normal and invalid sizes (0, -1, NaN)
        const chunks = chunkGalleryExportItems(Array.from({ length: 45 }, (_, i) => i), 20)
        expect(chunks.map(c => c.length)).toEqual([20, 20, 5])
        expect(chunkGalleryExportItems([1, 2, 3], 0)).toEqual([[1, 2, 3]])
        expect(chunkGalleryExportItems([1, 2, 3], -5)).toEqual([[1, 2, 3]])
        expect(chunkGalleryExportItems([1, 2, 3], Number.NaN)).toEqual([[1, 2, 3]])
        expect(GALLERY_EXPORT_CHUNK_SIZE).toBe(20)

        expect(describeGalleryExportErrorCode('E_EXPORT_DISK_FULL')).toContain('저장 공간')
        expect(describeGalleryExportErrorCode('E_EXPORT_PERMISSION')).toContain('권한')

        const summary = summarizeGalleryExportResult(
            3,
            [
                {
                    relativePath: 'a.png',
                    originalDisplayName: 'a.png',
                    savedDisplayName: 'a.png',
                    albumPath: 'Pictures/NAI Blue',
                    mediaUri: 'content://media/external/images/media/1',
                    wasDuplicate: false,
                },
                {
                    relativePath: 'b.png',
                    originalDisplayName: 'b.png',
                    savedDisplayName: 'b (2).png',
                    albumPath: 'Pictures/NAI Blue',
                    mediaUri: 'content://media/external/images/media/2',
                    wasDuplicate: true,
                },
            ],
            [{ relativePath: 'c.png', displayName: 'c.png', code: 'E_EXPORT_DISK_FULL' }],
        )
        expect(summary.exportedCount).toBe(2)
        expect(summary.duplicateCount).toBe(1)
        expect(summary.failedCount).toBe(1)
        expect(summary.duplicates[0]?.savedDisplayName).toBe('b (2).png')
    })
})

describe('Phase 13A mobile LIFO back stack controller', () => {
    it('closes nested layers strictly in LIFO order before navigating home or exiting', () => {
        const stack = new MobileBackStackController()
        const closed: string[] = []
        stack.push({ id: 'production-popup', kind: 'popup', onClose: () => closed.push('popup') })
        stack.push({ id: 'edit-sheet', kind: 'sheet', onClose: () => closed.push('sheet') })
        stack.push({ id: 'floating-remote', kind: 'remote', onClose: () => closed.push('remote') })
        expect(stack.peekTopId()).toBe('floating-remote')

        expect(stack.handleBackPress({ isHomeRoute: false, hasActiveGeneration: false })).toEqual({
            action: 'closed-layer',
            layerId: 'floating-remote',
            kind: 'remote',
        })
        expect(stack.handleBackPress({ isHomeRoute: false, hasActiveGeneration: false })).toEqual({
            action: 'closed-layer',
            layerId: 'edit-sheet',
            kind: 'sheet',
        })
        expect(stack.handleBackPress({ isHomeRoute: false, hasActiveGeneration: false })).toEqual({
            action: 'closed-layer',
            layerId: 'production-popup',
            kind: 'popup',
        })
        expect(closed).toEqual(['remote', 'sheet', 'popup'])
        expect(stack.peekTopId()).toBeNull()

        // Non-home route returns to home first
        expect(stack.handleBackPress({ isHomeRoute: false, hasActiveGeneration: false })).toEqual({
            action: 'navigate-home',
        })

        // Active generation on home route warns instead of abrupt exit
        expect(stack.handleBackPress({ isHomeRoute: true, hasActiveGeneration: true, nowMs: 1000 })).toEqual({
            action: 'warn-active-generation',
        })

        // Double back within 2s exits cleanly (exact 2000ms boundary included); expired prompts again
        expect(stack.handleBackPress({ isHomeRoute: true, hasActiveGeneration: false, nowMs: 1000 })).toEqual({
            action: 'toast-confirm-exit',
        })
        expect(
            stack.handleBackPress({
                isHomeRoute: true,
                hasActiveGeneration: false,
                nowMs: 1000 + DOUBLE_BACK_EXIT_WINDOW_MS,
            }),
        ).toEqual({ action: 'exit-app' })

        expect(stack.handleBackPress({ isHomeRoute: true, hasActiveGeneration: false, nowMs: 5000 })).toEqual({
            action: 'toast-confirm-exit',
        })
        expect(
            stack.handleBackPress({
                isHomeRoute: true,
                hasActiveGeneration: false,
                nowMs: 5000 + DOUBLE_BACK_EXIT_WINDOW_MS + 1,
            }),
        ).toEqual({ action: 'toast-confirm-exit' })
        expect(
            stack.handleBackPress({
                isHomeRoute: true,
                hasActiveGeneration: false,
                nowMs: 5000 + DOUBLE_BACK_EXIT_WINDOW_MS + 500,
            }),
        ).toEqual({ action: 'exit-app' })
    })

    it('supports disposer, clear, push resetting exit window, re-promotion, and onClose pushing a new layer', () => {
        const stack = new MobileBackStackController()
        const listener = vi.fn()
        const unsub = stack.subscribe(listener)
        const removeA = stack.push({ id: 'a', kind: 'overlay', onClose: () => {} })
        stack.push({ id: 'b', kind: 'modal', onClose: () => {} })
        stack.push({ id: 'a', kind: 'overlay', onClose: () => {} })
        expect(stack.getLayers().map(l => l.id)).toEqual(['b', 'a'])
        expect(listener).toHaveBeenCalledTimes(3)

        removeA()
        expect(stack.getLayers().map(l => l.id)).toEqual(['b'])

        // onClose pushing a confirmation layer stays on stack
        stack.push({
            id: 'outer',
            kind: 'sheet',
            onClose: () => {
                stack.push({ id: 'confirm-discard', kind: 'modal', onClose: () => {} })
            },
        })
        stack.handleBackPress({ isHomeRoute: true, hasActiveGeneration: false })
        expect(stack.peekTopId()).toBe('confirm-discard')

        stack.clear()
        expect(stack.getDepth()).toBe(0)

        // Pushing a layer resets an armed double-back exit window
        expect(stack.handleBackPress({ isHomeRoute: true, hasActiveGeneration: false, nowMs: 1000 })).toEqual({
            action: 'toast-confirm-exit',
        })
        const disposeTemp = stack.push({ id: 'temp', kind: 'menu', onClose: () => {} })
        disposeTemp()
        expect(stack.handleBackPress({ isHomeRoute: true, hasActiveGeneration: false, nowMs: 1500 })).toEqual({
            action: 'toast-confirm-exit',
        })
        unsub()
    })
})

describe('Phase 13A mobile foreground-only generation state machine', () => {
    it('enforces atomic 1-image intent lock, idempotent background pause, and banner resume gating', () => {
        let state = createInitialMobileForegroundState()
        expect(canDispatchMobileRequest(state)).toBe(true)
        expect(shouldKeepMobileScreenOn(state, true, false)).toBe(false)

        const first = tryBeginMobileDispatchIntent(state, {
            requestId: 'req-1',
            path: 'production',
            label: '봄 화보',
            startedAtMs: 100,
        })
        expect(first.accepted).toBe(true)
        state = first.nextState
        expect(canDispatchMobileRequest(state)).toBe(false)
        expect(shouldKeepMobileScreenOn(state, true, true)).toBe(true)
        expect(shouldKeepMobileScreenOn(state, false, true)).toBe(false)

        // Overlapping second intent is atomically rejected (never overwrites req-1)
        const overlap = tryBeginMobileDispatchIntent(state, {
            requestId: 'req-2',
            path: 'single',
            label: '중복 시도',
            startedAtMs: 120,
        })
        expect(overlap.accepted).toBe(false)
        expect(overlap.nextState.pendingIntent?.requestId).toBe('req-1')

        // Mismatched settle requestId is ignored
        expect(settlePendingMobileIntent(state, 'req-other', 'saved').pendingIntent?.requestId).toBe('req-1')

        // Nested system dialogs suppress transient background pause
        state = beginSystemDialog(beginSystemDialog(state))
        state = endSystemDialog(state)
        const ignored = handleEnterBackground(state, {
            activePaths: ['production'],
            doneCount: 2,
            totalCount: 10,
            nowMs: 200,
        })
        expect(ignored.shouldPauseRunners).toBe(false)
        expect(ignored.notification).toBeNull()
        state = endSystemDialog(ignored.nextState)

        // First real background transition pauses all active paths & emits notification
        const bg = handleEnterBackground(state, {
            activePaths: ['production', 'style-lab'],
            doneCount: 2,
            totalCount: 10,
            nowMs: 300,
        })
        expect(bg.shouldPauseRunners).toBe(true)
        expect(bg.nextState.pauseReason).toBe('background')
        expect(bg.nextState.backgroundPause?.paths).toEqual(['production', 'style-lab'])
        expect(bg.nextState.backgroundPause?.drainingInFlight).toBe(true)
        expect(bg.notification?.kind).toBe('background_paused')
        expect(bg.notification?.title).toContain('일시정지')
        expect(shouldKeepMobileScreenOn(bg.nextState, true, true)).toBe(false)

        // Duplicate background signal (e.g. native onStop after visibilitychange) is strictly idempotent
        const bgDup = handleEnterBackground(bg.nextState, {
            activePaths: [],
            doneCount: 0,
            totalCount: 0,
            nowMs: 320,
        })
        expect(bgDup.shouldPauseRunners).toBe(false)
        expect(bgDup.notification).toBeNull()
        expect(bgDup.nextState.backgroundPause?.paths).toEqual(['production', 'style-lab'])
        expect(bgDup.nextState.backgroundPause?.doneCount).toBe(2)

        // Returning before pending 1-image settles blocks both automatic dispatch and banner resume
        let returned = handleReturnForeground(bgDup.nextState)
        expect(returned.returnBannerVisible).toBe(true)
        expect(canDispatchMobileRequest(returned)).toBe(false)
        expect(canResumeMobileFromBanner(returned)).toBe(false)

        // Once the draining 1 image saves, banner resume unlocks while automatic dispatch awaits user tap
        returned = settlePendingMobileIntent(returned, 'req-1', 'saved')
        expect(canResumeMobileFromBanner(returned)).toBe(true)
        expect(canDispatchMobileRequest(returned)).toBe(false)
        expect(returned.backgroundPause?.doneCount).toBe(3)
        expect(returned.backgroundPause?.drainingInFlight).toBe(false)

        returned = dismissReturnBanner(returned)
        expect(returned.returnBannerVisible).toBe(false)
        expect(canDispatchMobileRequest(returned)).toBe(true)
    })

    it('clears manual pause on new dispatch/resume, shows foreground outcome_unknown banner, and hardens rehydrate', () => {
        let state = recordManualPause(createInitialMobileForegroundState())
        const bg = handleEnterBackground(state, {
            activePaths: ['production'],
            doneCount: 1,
            totalCount: 5,
        })
        expect(bg.shouldPauseRunners).toBe(false)
        expect(bg.nextState.pauseReason).toBe('manual')
        const returned = handleReturnForeground(bg.nextState)
        expect(returned.returnBannerVisible).toBe(false)

        // Regression #1: starting a new generation (or explicit manual resume) MUST re-enable background guard
        const resumed = clearManualPause(returned)
        expect(resumed.pauseReason).toBe('none')
        const bgAfterResume = handleEnterBackground(resumed, {
            activePaths: ['production'],
            doneCount: 2,
            totalCount: 5,
        })
        expect(bgAfterResume.shouldPauseRunners).toBe(true)
        expect(bgAfterResume.nextState.pauseReason).toBe('background')

        // Starting a new dispatch directly from manual pause also clears manual pause
        const restarted = tryBeginMobileDispatchIntent(returned, {
            requestId: 'req-after-manual',
            path: 'single',
            label: '재시작',
            startedAtMs: 400,
        })
        expect(restarted.accepted).toBe(true)
        expect(restarted.nextState.pauseReason).toBe('none')

        // Regression #8: foreground outcome_unknown immediately shows banner & blocks auto-dispatch
        const unknownInFg = settlePendingMobileIntent(restarted.nextState, 'req-after-manual', 'outcome_unknown')
        expect(unknownInFg.returnBannerVisible).toBe(true)
        expect(unknownInFg.outcomeUnknownIntent?.requestId).toBe('req-after-manual')
        expect(canDispatchMobileRequest(unknownInFg)).toBe(false)
        expect(
            tryBeginMobileDispatchIntent(unknownInFg, {
                requestId: 'req-blocked',
                path: 'single',
                label: '차단돼야 함',
                startedAtMs: 450,
            }).accepted,
        ).toBe(false)

        // Failed settle clears pending and marks pauseReason = 'error'
        const afterAck = dismissReturnBanner(unknownInFg)
        const withFail = recordPendingMobileIntent(afterAck, {
            requestId: 'req-fail',
            path: 'style-lab',
            label: '실패 테스트',
            startedAtMs: 480,
        })
        const failed = settlePendingMobileIntent(withFail, 'req-fail', 'failed')
        expect(failed.pendingIntent).toBeNull()
        expect(failed.pauseReason).toBe('error')

        // Simulate process death mid-flight -> persisted pendingIntent becomes outcomeUnknownIntent
        const midFlight = recordPendingMobileIntent(createInitialMobileForegroundState(), {
            requestId: 'req-paid-99',
            path: 'smart-tools',
            label: '업스케일',
            startedAtMs: 500,
        })
        const restored = rehydrateMobileForegroundState(serializeMobileForegroundState(midFlight))
        expect(restored.pendingIntent).toBeNull()
        expect(restored.outcomeUnknownIntent?.requestId).toBe('req-paid-99')
        expect(restored.pauseReason).toBe('error')
        expect(restored.returnBannerVisible).toBe(true)

        // Hardened rehydrate: corrupted JSON, wrong shapes, stale 'manual' cleared
        expect(rehydrateMobileForegroundState('{not json')).toEqual(createInitialMobileForegroundState())
        expect(rehydrateMobileForegroundState('{"pauseReason":"manual"}').pauseReason).toBe('none')
        expect(
            rehydrateMobileForegroundState('{"pendingIntent":{"requestId":123,"path":"bad"}}').outcomeUnknownIntent,
        ).toBeNull()

        const errNotice = buildPauseNotificationSpec('error_paused', 4, 10)
        expect(errNotice.kind).toBe('error_paused')
        expect(errNotice.body).toContain('4 / 10장 완료')
    })
})

describe('Phase 13A MobileForegroundCoordinator integration', () => {
    it('handles duplicate background signals, keep-screen-on resync, system dialog hidden exit, permission notice, and start/stop race', async () => {
        let hidden = false
        let lifecycleCb: ((event: AndroidLifecycleEvent) => void) | null = null
        let firstUnsubResolve: ((fn: () => Promise<void>) => void) | null = null
        const firstUnsubSpy = vi.fn(async () => {})
        const secondUnsubSpy = vi.fn(async () => {})
        let subscribeCalls = 0
        const keepScreenCalls: boolean[] = []
        const notifyCalls: string[] = []
        let running = true
        const pauseSpy = vi.fn(() => { running = false })
        const resumeSpy = vi.fn(() => { running = true })

        const coord = new MobileForegroundCoordinator({
            isMobile: true,
            isAndroid: true,
            readStorage: () => null,
            writeStorage: () => {},
            getDocumentHidden: () => hidden,
            subscribeLifecycle: cb => {
                subscribeCalls += 1
                if (subscribeCalls === 1) {
                    return new Promise(resolve => {
                        firstUnsubResolve = resolve
                    })
                }
                lifecycleCb = cb
                return Promise.resolve(secondUnsubSpy)
            },
            setKeepScreenOn: async enabled => {
                keepScreenCalls.push(enabled)
                return true
            },
            notifyPaused: async spec => {
                notifyCalls.push(spec.kind)
                return { delivered: false, permissionRequired: true }
            },
            cancelAlert: async () => {},
            sendFallbackNotification: async () => true,
        })

        const runner: RegisteredMobileRunner = {
            path: 'production',
            isRunning: () => running,
            getProgress: () => ({ done: 3, total: 10 }),
            pause: pauseSpy,
            resume: resumeSpy,
        }
        coord.registerRunner(runner)

        // Rapid start -> stop -> start cleans up late-resolving first subscription
        coord.start()
        coord.stop()
        coord.start()
        firstUnsubResolve?.(firstUnsubSpy)
        await Promise.resolve()
        await Promise.resolve()
        expect(firstUnsubSpy).toHaveBeenCalledTimes(1)
        expect(keepScreenCalls.length).toBeGreaterThanOrEqual(2)

        // System dialog exit while hidden triggers background pause + records notification permission required
        await coord.withSystemDialog(async () => {
            hidden = true
            lifecycleCb?.({ state: 'paused', timestampMs: 1000 })
            expect(pauseSpy).not.toHaveBeenCalled()
        })
        await Promise.resolve()
        expect(pauseSpy).toHaveBeenCalledTimes(1)
        expect(notifyCalls).toEqual(['background_paused'])
        expect(coord.getSnapshot().notificationPermissionRequired).toBe(true)

        // Duplicate native paused event while already backgrounded does NOT overwrite summary or re-notify
        lifecycleCb?.({ state: 'paused', timestampMs: 1020 })
        expect(pauseSpy).toHaveBeenCalledTimes(1)
        expect(notifyCalls).toEqual(['background_paused'])
        expect(coord.getSnapshot().backgroundPause?.doneCount).toBe(3)

        // Foreground resume cancels alert, force-resyncs keep-screen-on, and 1-tap resume works
        hidden = false
        lifecycleCb?.({ state: 'resumed', timestampMs: 2000 })
        expect(coord.resumePausedRunners()).toBe(true)
        expect(resumeSpy).toHaveBeenCalledTimes(1)
        expect(coord.getSnapshot().returnBannerVisible).toBe(false)
        expect(coord.canDispatchNewRequest()).toBe(true)

        // notifyErrorPaused stays silent while user is watching in foreground
        coord.notifyErrorPaused(4, 10)
        expect(notifyCalls).toEqual(['background_paused'])

        coord.stop()
        expect(secondUnsubSpy).toHaveBeenCalledTimes(1)
    })
})
