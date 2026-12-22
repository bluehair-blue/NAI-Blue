import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { ACTION_BY_ID, CENTER_PAGER_BLOCKS, DEFAULT_ACTIONS } from '@/domain/shortcuts/keymap'
import {
    isAltPeekKey,
    isImeProtectedKey,
    normalizeKeyboardEvent,
} from '@/domain/shortcuts/normalize'
import type { ActionDefinition, ActionId, KeyChord } from '@/domain/shortcuts/types'
import {
    getAdjacentNavigationRoute,
    getNavigationRouteByNumber,
    resolvePageIdFromPathname,
} from '@/components/shell/navigation-items'
import { hasBlockingLayer, isEditableTarget } from '@/lib/keyboard/shortcut-scope'
import { triggerActiveToastUndo } from '@/lib/toast'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'
import { supportsKeyboardShortcuts } from '@/platform/runtime'
import { useShortcutStore } from '@/stores/shortcut-store'

/**
 * Unmodified Tab/Shift+Tab always remain available to native browser focus traversal
 * and accessibility navigation, even when app shortcuts are enabled.
 */
export function shouldPreserveNativeTabNavigation(
    event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): boolean {
    return event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey
}

function isNavigationKeyForKeyboardHint(event: KeyboardEvent): boolean {
    if (isImeProtectedKey(event)) return false
    if (['Alt', 'Control', 'Shift', 'Meta'].includes(event.key)) return false
    if (/^(Tab|Escape|F([1-9]|1[0-2]))$/.test(event.key)) return true
    if (event.altKey || event.ctrlKey || event.metaKey) return true
    if (event.key.startsWith('Arrow') && !isEditableTarget(event.target)) return true
    return false
}

function findMatchingActionsForChord(
    chord: KeyChord,
    bindings: Readonly<Record<ActionId, KeyChord | null>>,
    activeZoneId: string,
): ActionDefinition[] {
    const isCenter = CENTER_PAGER_BLOCKS.has(activeZoneId)
    const matched = DEFAULT_ACTIONS.filter(action => {
        if (bindings[action.id] !== chord) return false
        if (action.scope === 'global' || action.scope === 'zone-jump') return true
        if (action.blockId === activeZoneId) return true
        if (action.blockId === 'center-pager' && isCenter) return true
        return false
    })

    // Priority: exact block action > shared center-pager > zone-jump > normal global > fallback global
    matched.sort((a, b) => {
        const rank = (def: ActionDefinition) => {
            if (def.scope === 'block' && def.blockId === activeZoneId) return 0
            if (def.scope === 'block' && def.blockId === 'center-pager') return 1
            if (def.scope === 'zone-jump') return 2
            if (def.precedence === 'fallback') return 4
            return 3
        }
        return rank(a) - rank(b)
    })
    return matched
}

export function useShortcuts() {
    const navigate = useNavigate()
    const location = useLocation()
    const bindings = useShortcutStore(state => state.bindings)
    const enabled = useShortcutStore(state => state.enabled)
    const hintMode = useShortcutStore(state => state.hintMode)
    const cycleHintMode = useShortcutStore(state => state.cycleHintMode)
    const byKeyboardRef = useRef(false)

    // Keep registry page synchronized with router path.
    useEffect(() => {
        workbenchFocusRegistry.setActivePage(resolvePageIdFromPathname(location.pathname))
    }, [location.pathname])

    // Track focus changes so active block highlight & bottom legend stay in sync.
    useEffect(() => {
        const handleFocusIn = () => {
            // An open select list sits outside every block; following it would light up the home block meanwhile.
            if (workbenchFocusRegistry.hasOpenOverlay() || hasBlockingLayer(document)) return
            workbenchFocusRegistry.syncZoneFromDocument()
        }
        document.addEventListener('focusin', handleFocusIn)
        return () => document.removeEventListener('focusin', handleFocusIn)
    }, [])

    // Shortcut hint visibility modes ('always' | 'alt' | 'keyboard') with zero layout shift.
    useEffect(() => {
        if (typeof document === 'undefined') return
        let altPeek = false

        const applyHintVisibility = () => {
            document.documentElement.toggleAttribute('data-no-shortcuts', !supportsKeyboardShortcuts)
            const shown = !supportsKeyboardShortcuts || !enabled
                ? false
                : hintMode === 'always'
                    || (hintMode === 'alt' ? altPeek : byKeyboardRef.current)
            document.documentElement.dataset.keys = hintMode
            document.documentElement.toggleAttribute('data-keys-hidden', !shown)
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (!supportsKeyboardShortcuts || !enabled) return
            if (isAltPeekKey(event)) {
                event.preventDefault()
                if (hintMode === 'alt' && !altPeek) {
                    altPeek = true
                    applyHintVisibility()
                }
                return
            }
            if (isNavigationKeyForKeyboardHint(event) && !byKeyboardRef.current) {
                byKeyboardRef.current = true
                if (hintMode === 'keyboard') applyHintVisibility()
            }
        }

        const dropAlt = () => {
            if (altPeek) {
                altPeek = false
                applyHintVisibility()
            }
        }

        // Release Alt-peek whenever AltLeft is lifted, even if Shift was held (e.g. Alt+Shift layout switch).
        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code === 'AltLeft') {
                event.preventDefault()
                dropAlt()
            }
        }

        const handleMouseDown = (event: MouseEvent) => {
            // Clicking inside the bottom shortcut legend (e.g. hint mode switch) preserves keyboard-hint state.
            if (event.target instanceof Element && event.target.closest('[data-legend]')) return
            if (byKeyboardRef.current) {
                byKeyboardRef.current = false
                if (hintMode === 'keyboard') applyHintVisibility()
            }
        }

        applyHintVisibility()
        document.addEventListener('keydown', handleKeyDown, true)
        document.addEventListener('keyup', handleKeyUp, true)
        window.addEventListener('blur', dropAlt)
        document.addEventListener('mousedown', handleMouseDown, true)
        return () => {
            document.removeEventListener('keydown', handleKeyDown, true)
            document.removeEventListener('keyup', handleKeyUp, true)
            window.removeEventListener('blur', dropAlt)
            document.removeEventListener('mousedown', handleMouseDown, true)
        }
    }, [hintMode, enabled])

    // Main keyboard dispatch loop.
    useEffect(() => {
        if (!supportsKeyboardShortcuts || !enabled) return
        const isMacPlatform = typeof navigator !== 'undefined'
            && (navigator.platform.toUpperCase().includes('MAC') || navigator.userAgent.toUpperCase().includes('MAC'))

        const layerOpenAtKeyDown = new WeakSet<KeyboardEvent>()
        const recordLayerAtKeyDown = (event: KeyboardEvent) => {
            if (hasBlockingLayer(document)) layerOpenAtKeyDown.add(event)
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return
            if (shouldPreserveNativeTabNavigation(event)) return
            if (isImeProtectedKey(event)) return

            const chord = normalizeKeyboardEvent(event, isMacPlatform)
            if (!chord) return

            // Active workbench overlay (EditModal / ConfirmDialog / ActionMenu):
            // supports toggle-close when the opener ActionId is pressed again and prevents browser defaults on owned chords.
            const topOverlay = workbenchFocusRegistry.getTopOverlay()
            if (topOverlay) {
                if (topOverlay.openerActionId && bindings[topOverlay.openerActionId] === chord) {
                    event.preventDefault()
                    if (!event.repeat) topOverlay.close()
                    return
                }
                if ((event.ctrlKey || event.altKey) && DEFAULT_ACTIONS.some(action => bindings[action.id] === chord)) {
                    event.preventDefault()
                }
                return
            }

            const blockingLayerOpen = layerOpenAtKeyDown.has(event) || hasBlockingLayer(document)
            if (blockingLayerOpen) {
                // Prevent browser defaults (find, print, reload) for app-owned Ctrl/Alt chords.
                if (event.ctrlKey || event.altKey) {
                    const owned = DEFAULT_ACTIONS.some(action => bindings[action.id] === chord)
                    if (owned) event.preventDefault()
                }
                return
            }

            // Fixed top-level screen switching: Ctrl+1..7 and Ctrl+PageUp/PageDown
            if (/^Ctrl\+[1-7]$/.test(chord)) {
                const route = getNavigationRouteByNumber(Number(chord.slice(5)))
                if (route) {
                    event.preventDefault()
                    if (!event.repeat) navigate(route)
                }
                return
            }
            if (chord === 'Ctrl+PageDown' || chord === 'Ctrl+PageUp') {
                event.preventDefault()
                if (!event.repeat) {
                    navigate(getAdjacentNavigationRoute(location.pathname, chord === 'Ctrl+PageDown' ? 'next' : 'prev'))
                }
                return
            }

            const editable = isEditableTarget(event.target)
            if (chord === 'Escape' && !editable) {
                if (!event.repeat && workbenchFocusRegistry.executeEscape()) {
                    event.preventDefault()
                }
                return
            }

            const activeZoneId = workbenchFocusRegistry.getActiveZoneId()
                || workbenchFocusRegistry.getHomeZone()?.id
                || ''
            const candidates = findMatchingActionsForChord(chord, bindings, activeZoneId)

            for (const action of candidates) {
                if (editable && !action.allowInInput) continue
                if (event.repeat && !action.allowRepeat) {
                    if (event.ctrlKey || event.altKey) event.preventDefault()
                    return
                }

                if (action.id === 'global.toggleHintMode') {
                    event.preventDefault()
                    cycleHintMode()
                    return
                }

                if (action.id === 'global.undoToast') {
                    if (triggerActiveToastUndo()) {
                        event.preventDefault()
                        return
                    }
                    continue
                }

                if (action.scope === 'zone-jump' && action.zoneSlot) {
                    // Explicit page-level zone handlers (e.g. Images foldable folders Alt+A, Alt+V production toggle) take priority.
                    if (workbenchFocusRegistry.executeAction(action.id, event)) {
                        event.preventDefault()
                        return
                    }
                    const jumped = workbenchFocusRegistry.goToSlot(action.zoneSlot, true)
                    if (jumped) {
                        event.preventDefault()
                        return
                    }
                    continue
                }

                if (workbenchFocusRegistry.executeAction(action.id, event)) {
                    event.preventDefault()
                    return
                }
            }
        }

        window.addEventListener('keydown', recordLayerAtKeyDown, true)
        window.addEventListener('keydown', handleKeyDown)
        return () => {
            window.removeEventListener('keydown', recordLayerAtKeyDown, true)
            window.removeEventListener('keydown', handleKeyDown)
        }
    }, [bindings, cycleHintMode, enabled, location.pathname, navigate])
}

export function getActionLabel(actionId: ActionId): string {
    return ACTION_BY_ID[actionId]?.defaultLabel ?? actionId
}
