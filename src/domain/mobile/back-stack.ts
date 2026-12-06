/**
 * Pure LIFO Android hardware/gesture Back stack controller (Phase 13, Decision 31).
 *
 * Layers close in the exact reverse order they were opened (LIFO) instead of a fixed
 * type hierarchy, so nested flows like ProductionPopup -> EditSheet -> PromptEditCard
 * unwind predictably without accidentally closing the underlying popup first.
 */

export type MobileBackLayerKind =
    | 'modal'
    | 'menu'
    | 'remote'
    | 'sheet'
    | 'popup'
    | 'overlay'

export interface MobileBackLayer {
    readonly id: string
    readonly kind: MobileBackLayerKind
    readonly onClose: () => void
}

export type MobileBackOutcome =
    | { readonly action: 'closed-layer'; readonly layerId: string; readonly kind: MobileBackLayerKind }
    | { readonly action: 'navigate-home' }
    | { readonly action: 'warn-active-generation' }
    | { readonly action: 'toast-confirm-exit' }
    | { readonly action: 'exit-app' }

export interface MobileBackContext {
    readonly isHomeRoute: boolean
    readonly hasActiveGeneration: boolean
    readonly nowMs?: number
}

export const DOUBLE_BACK_EXIT_WINDOW_MS = 2_000

export class MobileBackStackController {
    private layers: MobileBackLayer[] = []
    private lastRootBackAtMs: number | null = null
    private readonly listeners = new Set<() => void>()

    getDepth(): number {
        return this.layers.length
    }

    peekTopId(): string | null {
        const top = this.layers[this.layers.length - 1]
        return top ? top.id : null
    }

    getLayers(): readonly MobileBackLayer[] {
        return this.layers
    }

    push(layer: MobileBackLayer): () => void {
        // Re-pushing an existing id moves it to the top of the LIFO stack.
        this.layers = [...this.layers.filter(item => item.id !== layer.id), layer]
        this.lastRootBackAtMs = null
        this.emit()
        return () => this.remove(layer.id)
    }

    remove(id: string): void {
        const next = this.layers.filter(item => item.id !== id)
        if (next.length === this.layers.length) return
        this.layers = next
        this.emit()
    }

    clear(): void {
        if (this.layers.length === 0 && this.lastRootBackAtMs === null) return
        this.layers = []
        this.lastRootBackAtMs = null
        this.emit()
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener)
        return () => {
            this.listeners.delete(listener)
        }
    }

    handleBackPress(ctx: MobileBackContext): MobileBackOutcome {
        const top = this.layers[this.layers.length - 1]
        if (top) {
            this.layers = this.layers.slice(0, -1)
            this.lastRootBackAtMs = null
            this.emit()
            top.onClose()
            return { action: 'closed-layer', layerId: top.id, kind: top.kind }
        }

        if (!ctx.isHomeRoute) {
            this.lastRootBackAtMs = null
            return { action: 'navigate-home' }
        }

        if (ctx.hasActiveGeneration) {
            this.lastRootBackAtMs = null
            return { action: 'warn-active-generation' }
        }

        const now = ctx.nowMs ?? Date.now()
        if (this.lastRootBackAtMs !== null && now - this.lastRootBackAtMs <= DOUBLE_BACK_EXIT_WINDOW_MS) {
            this.lastRootBackAtMs = null
            return { action: 'exit-app' }
        }

        this.lastRootBackAtMs = now
        return { action: 'toast-confirm-exit' }
    }

    private emit(): void {
        for (const listener of this.listeners) {
            listener()
        }
    }
}

export const mobileBackStack = new MobileBackStackController()
