/**
 * Imperative workbench focus-zone, action-command, and visible-badge registry.
 *
 * Dependencies: domain/shortcuts types.
 * Interacts with: WorkbenchFocusContext, AppShell, ShortcutBadge, useShortcuts, BottomLegend.
 * Why: keeps DOM element refs and action callbacks out of Zustand stores while allowing
 * O(1) lookup for zone jumps, ActionId execution, overlay toggle-close, and automatic
 * hiding of visible UI badges in the bottom shortcut legend (Decision 24 & 26).
 */

import { CENTER_PAGER_BLOCKS } from '@/domain/shortcuts/keymap'
import type { ActionId, WorkbenchPageId, ZoneSlot } from '@/domain/shortcuts/types'

export interface FocusZoneRegistration {
    readonly id: string
    readonly title: string
    readonly slot: ZoneSlot
    readonly page: WorkbenchPageId | '*'
    readonly home?: boolean
    readonly getElement: () => HTMLElement | null
    readonly focus: () => void
    readonly rest?: () => void
    readonly leave?: () => boolean | void
    readonly canLeave?: () => boolean
}

export interface ActionHandlerRegistration {
    readonly actionId: ActionId
    readonly blockId: string
    readonly page?: WorkbenchPageId | '*'
    readonly label?: string
    readonly when?: () => boolean
    readonly run: (event: KeyboardEvent | null) => boolean | void
}

export interface ActiveOverlayEntry {
    readonly id: string
    readonly openerActionId: ActionId | null
    readonly close: () => void
}

type RegistryListener = () => void

class WorkbenchFocusRegistry {
    private readonly zones = new Map<string, FocusZoneRegistration>()
    private readonly handlers = new Set<ActionHandlerRegistration>()
    private readonly overlays: ActiveOverlayEntry[] = []
    private readonly listeners = new Set<RegistryListener>()
    private activePage: WorkbenchPageId = 'images'
    private activeZoneId = ''
    private version = 0

    subscribe(listener: RegistryListener): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    getVersion(): number {
        return this.version
    }

    private emit(): void {
        this.version += 1
        for (const listener of this.listeners) listener()
    }

    /** Triggers a subscriber refresh when reactive zone capabilities (e.g. canLeave) change. */
    notify(): void {
        this.emit()
    }

    setActivePage(page: WorkbenchPageId): void {
        if (this.activePage === page) return
        this.activePage = page
        this.syncZoneFromDocument()
        this.emit()
    }

    getActivePage(): WorkbenchPageId {
        return this.activePage
    }

    getActiveZoneId(): string {
        return this.activeZoneId
    }

    getActiveZone(): FocusZoneRegistration | null {
        const zone = this.zones.get(this.activeZoneId)
        if (zone && this.isZoneOnActivePage(zone)) return zone
        return this.getHomeZone()
    }

    isZoneOnActivePage(zone: FocusZoneRegistration): boolean {
        return zone.page === '*' || zone.page === this.activePage
    }

    getPageZones(page: WorkbenchPageId = this.activePage): FocusZoneRegistration[] {
        return [...this.zones.values()].filter(zone => zone.page === '*' || zone.page === page)
    }

    getHomeZone(page: WorkbenchPageId = this.activePage): FocusZoneRegistration | null {
        return this.getPageZones(page).find(zone => zone.home) ?? this.getPageZones(page)[0] ?? null
    }

    registerZone(zone: FocusZoneRegistration): () => void {
        this.zones.set(zone.id, zone)
        this.emit()
        return () => {
            if (this.zones.get(zone.id) === zone) {
                this.zones.delete(zone.id)
                if (this.activeZoneId === zone.id) this.activeZoneId = ''
                this.emit()
            }
        }
    }

    registerAction(handler: ActionHandlerRegistration): () => void {
        this.handlers.add(handler)
        this.emit()
        return () => {
            this.handlers.delete(handler)
            this.emit()
        }
    }

    pushOverlay(entry: ActiveOverlayEntry): () => void {
        this.overlays.push(entry)
        this.emit()
        return () => {
            const idx = this.overlays.indexOf(entry)
            if (idx >= 0) {
                this.overlays.splice(idx, 1)
                this.emit()
            }
        }
    }

    getTopOverlay(): ActiveOverlayEntry | null {
        return this.overlays.length > 0 ? this.overlays[this.overlays.length - 1] : null
    }

    hasOpenOverlay(): boolean {
        return this.overlays.length > 0
    }

    setActiveZone(zoneId: string): void {
        if (this.activeZoneId === zoneId) return
        this.activeZoneId = zoneId
        if (typeof document !== 'undefined') {
            document.body.dataset.zone = zoneId
            for (const zone of this.zones.values()) {
                const el = zone.getElement()
                if (el) el.dataset.here = zone.id === zoneId ? 'true' : 'false'
            }
        }
        this.emit()
    }

    zoneOfElement(target: EventTarget | null): string {
        if (!(target instanceof Element)) return ''
        const matching: Array<{ zone: FocusZoneRegistration; el: HTMLElement }> = []
        for (const zone of this.zones.values()) {
            if (!this.isZoneOnActivePage(zone)) continue
            const el = zone.getElement()
            if (el && el.contains(target)) {
                matching.push({ zone, el })
            }
        }
        if (matching.length === 0) return ''
        // Pick the innermost nested zone (e.g. board inside sheet).
        const innermost = matching.find(candidate =>
            matching.every(other => other.el.contains(candidate.el)),
        )
        return innermost?.zone.id ?? matching[0].zone.id
    }

    syncZoneFromDocument(): void {
        if (typeof document === 'undefined') return
        const found = this.zoneOfElement(document.activeElement)
        if (found) {
            this.setActiveZone(found)
        } else {
            const home = this.getHomeZone()
            this.setActiveZone(home?.id ?? '')
        }
    }

    goToZone(zoneId: string, again = false): boolean {
        const zone = this.zones.get(zoneId)
        if (!zone || !this.isZoneOnActivePage(zone)) return false
        if (again && this.activeZoneId === zoneId && zone.leave) {
            const closed = zone.leave()
            if (closed !== false) {
                this.syncZoneFromDocument()
                return true
            }
        }
        this.setActiveZone(zoneId)
        zone.focus()
        return true
    }

    goToSlot(slot: ZoneSlot, again = false): boolean {
        const target = this.getPageZones().find(zone => zone.slot === slot)
        if (!target) return false
        return this.goToZone(target.id, again)
    }

    goHome(): boolean {
        const home = this.getHomeZone()
        if (!home) return false
        return this.goToZone(home.id, false)
    }

    /** Returns true when Esc has a meaningful one-layer close or return-to-home action in the active zone. */
    canEscapeActiveZone(): boolean {
        const active = this.getActiveZone()
        if (!active) return false
        if (active.canLeave) return active.canLeave()
        const home = this.getHomeZone()
        return Boolean(home && home.id !== active.id)
    }

    /** Closes one active layer or returns focus to the page's home zone without side effects when already home. */
    executeEscape(): boolean {
        const active = this.getActiveZone()
        if (!active) return false
        if (active.leave) {
            const closed = active.leave()
            if (closed !== false) {
                this.syncZoneFromDocument()
                return true
            }
        }
        const home = this.getHomeZone()
        if (home && home.id !== active.id) {
            return this.goToZone(home.id, false)
        }
        return false
    }

    /**
     * Collects handlers eligible for `actionId` in the active zone, ordered with
     * block-local handlers before shared center-pager handlers before globals.
     */
    getMatchingHandlers(actionId: ActionId, zoneId: string = this.activeZoneId): ActionHandlerRegistration[] {
        const result: ActionHandlerRegistration[] = []
        const isCenter = CENTER_PAGER_BLOCKS.has(zoneId)
        for (const handler of this.handlers) {
            if (handler.actionId !== actionId) continue
            if (handler.page && handler.page !== '*' && handler.page !== this.activePage) continue
            const blockMatches = handler.blockId === '*'
                || handler.blockId === zoneId
                || (handler.blockId === 'center-pager' && isCenter)
            if (!blockMatches) continue
            if (handler.when && !handler.when()) continue
            result.push(handler)
        }
        result.sort((a, b) => {
            const rank = (blockId: string) => (blockId === zoneId ? 0 : blockId === 'center-pager' ? 1 : 2)
            return rank(a.blockId) - rank(b.blockId)
        })
        return result
    }

    executeAction(actionId: ActionId, event: KeyboardEvent | null = null): boolean {
        const zoneId = this.activeZoneId || this.getHomeZone()?.id || ''
        const candidates = this.getMatchingHandlers(actionId, zoneId)
        for (const handler of candidates) {
            const handled = handler.run(event)
            if (handled !== false) return true
        }
        return false
    }

    /** Lists registered actions for a zone so the bottom legend can display hidden shortcuts. */
    getLegendActionsForZone(zoneId: string): ActionHandlerRegistration[] {
        const isCenter = CENTER_PAGER_BLOCKS.has(zoneId)
        const list: ActionHandlerRegistration[] = []
        const seen = new Set<ActionId>()
        for (const handler of this.handlers) {
            if (handler.page && handler.page !== '*' && handler.page !== this.activePage) continue
            const matches = handler.blockId === zoneId
                || (handler.blockId === 'center-pager' && isCenter)
                || (handler.blockId === '*' && handler.page === this.activePage)
            if (!matches) continue
            if (handler.when && !handler.when()) continue
            if (seen.has(handler.actionId)) continue
            seen.add(handler.actionId)
            list.push(handler)
        }
        return list
    }

    /**
     * Reads visible `<kbd data-action="...">` elements inside the zone root so the
     * bottom legend automatically excludes shortcuts already exposed on buttons/switches.
     */
    getVisibleBadgeActionIds(zoneId: string): Set<ActionId> {
        const shown = new Set<ActionId>()
        const zone = this.zones.get(zoneId)
        const root = zone?.getElement()
        if (!root || typeof window === 'undefined') return shown

        const badges = root.querySelectorAll<HTMLElement>('[data-action]')
        for (const badge of badges) {
            if (badge.closest('[data-legend]')) continue
            if (badge.dataset.unbound === 'true') continue
            if (badge.offsetParent === null) continue
            const style = window.getComputedStyle(badge)
            if (style.display === 'none' || style.visibility === 'hidden') continue
            if (badge.dataset.zoneDim === 'true') continue
            const actionId = badge.dataset.action as ActionId | undefined
            if (actionId) shown.add(actionId)
        }
        return shown
    }
}

export const workbenchFocusRegistry = new WorkbenchFocusRegistry()
