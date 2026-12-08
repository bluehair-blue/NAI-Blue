import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { reportDiagnostic, notifyAppShellMounted } = vi.hoisted(() => ({
    reportDiagnostic: vi.fn(),
    notifyAppShellMounted: vi.fn(),
}))

vi.mock('@/services/diagnostics/error-registry', () => ({ reportDiagnostic }))
vi.mock('@/lib/startup-splash', () => ({ notifyAppShellMounted }))

import { AppErrorBoundary } from '@/components/startup/AppErrorBoundary'
import type { DiagnosticEvent } from '@/domain/diagnostics/types'

describe('AppErrorBoundary', () => {
    beforeEach(() => {
        reportDiagnostic.mockReset()
        notifyAppShellMounted.mockReset()
    })

    it('renders its children while nothing has failed', () => {
        const markup = renderToStaticMarkup(
            createElement(AppErrorBoundary, null, createElement('p', null, 'app content')),
        )

        expect(markup).toBe('<p>app content</p>')
        expect(reportDiagnostic).not.toHaveBeenCalled()
        expect(notifyAppShellMounted).not.toHaveBeenCalled()
    })

    const diagnostic = {
        eventId: 'event-1',
        occurredAt: '2026-12-08T05:10:20.000Z',
        appVersion: '1.6.1',
        code: 'UNKNOWN_ERROR',
        operation: 'ui.render',
        stage: 'error-boundary',
        redactedDeveloperMessage: 'scene is undefined',
    } as DiagnosticEvent

    it('switches to the failed state for any thrown value', () => {
        expect(AppErrorBoundary.getDerivedStateFromError()).toEqual({ failed: true })
    })

    it('releases the splash, reports the caught error exactly once and keeps its redacted record', () => {
        const error = new TypeError('scene is undefined at C:\\Users\\someone\\secret.png')
        const boundary = new AppErrorBoundary({ children: null })
        const setState = vi.spyOn(boundary, 'setState').mockImplementation(() => undefined)
        reportDiagnostic.mockReturnValue(diagnostic)

        boundary.componentDidCatch(error)

        expect(notifyAppShellMounted).toHaveBeenCalledTimes(1)
        expect(reportDiagnostic).toHaveBeenCalledTimes(1)
        expect(reportDiagnostic).toHaveBeenCalledWith(error, {
            operation: 'ui.render',
            stage: 'error-boundary',
            category: 'unknown',
            fatal: true,
        })
        expect(setState).toHaveBeenCalledWith({ diagnostic })
    })

    it('shows a recovery screen with the redacted diagnostic, reload and copy instead of the children', () => {
        const boundary = new AppErrorBoundary({ children: createElement('p', null, 'app content') })
        boundary.state = { failed: true, diagnostic, copied: false }

        const markup = renderToStaticMarkup(boundary.render() as ReactElement)

        expect(markup).not.toContain('app content')
        expect(markup).toContain('role="alert"')
        expect(markup).toContain('화면을 표시하지 못했어요')
        expect(markup).toContain('UNKNOWN_ERROR (ui.render / error-boundary)')
        expect(markup).toContain('scene is undefined')
        expect(markup).toContain('event-1')
        expect(markup).toContain('새로고침')
        expect(markup).toContain('오류 복사')
    })

    it('still shows the recovery actions before the diagnostic record arrives', () => {
        const boundary = new AppErrorBoundary({ children: null })
        boundary.state = { failed: true, diagnostic: null, copied: false }

        const markup = renderToStaticMarkup(boundary.render() as ReactElement)

        expect(markup).toContain('화면을 표시하지 못했어요')
        expect(markup).toContain('새로고침')
        expect(markup).not.toContain('data-testid="app-error-message"')
    })
})

describe('startup splash mount signal', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    async function loadSignal() {
        const signal = await vi.importActual<typeof import('@/lib/startup-splash')>('@/lib/startup-splash')
        signal.resetAppShellMountStateForTest()
        return signal
    }

    it('holds the callback until the shell reports its mount, then runs it once', async () => {
        const { notifyAppShellMounted: notify, waitForAppShellMount } = await loadSignal()
        const callback = vi.fn()

        waitForAppShellMount(callback, 5_000)
        vi.advanceTimersByTime(4_999)
        expect(callback).not.toHaveBeenCalled()

        notify()
        expect(callback).toHaveBeenCalledTimes(1)

        notify()
        vi.advanceTimersByTime(10_000)
        expect(callback).toHaveBeenCalledTimes(1)
    })

    it('runs the callback after the bounded fallback when nothing ever mounts', async () => {
        const { waitForAppShellMount } = await loadSignal()
        const callback = vi.fn()

        waitForAppShellMount(callback, 5_000)
        vi.advanceTimersByTime(5_000)

        expect(callback).toHaveBeenCalledTimes(1)
    })

    it('runs the callback immediately when the shell mounted first', async () => {
        const { notifyAppShellMounted: notify, waitForAppShellMount } = await loadSignal()
        const callback = vi.fn()

        notify()
        waitForAppShellMount(callback, 5_000)

        expect(callback).toHaveBeenCalledTimes(1)
    })
})
