import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type {
    PromptPresetRecord,
    SceneWorkbenchRecord,
    WorkbenchCharacterRecord,
} from '@/domain/workbench/types'
import { ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { ShortcutBadge } from '@/components/workbench/ShortcutBadge'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface BoardSceneEntry {
    readonly id: string
    readonly name: string
    readonly linkedPresetIds: readonly string[]
    readonly linkedCharacterIds: readonly string[]
}

export interface BoardBlockProps {
    readonly open: boolean
    readonly activeSceneId: string | null
    readonly activeSceneRecord: SceneWorkbenchRecord | null
    readonly presets: readonly PromptPresetRecord[]
    readonly scenes: readonly BoardSceneEntry[]
    readonly characters: readonly WorkbenchCharacterRecord[]
    readonly onOpenChange: (open: boolean) => void
    readonly onSelectScene: (sceneId: string) => void
    readonly onTogglePresetLink: (presetId: string) => void
    readonly onToggleCharacterLink: (characterId: string) => void
    readonly onJumpToEditor: () => void
    readonly canEscape: () => boolean
    readonly onEscape: () => boolean
}

interface ConnectionCurve {
    readonly id: string
    readonly d: string
    readonly active: boolean
}

const LOWER_KEYS = 'abcdefghijklmnopqrstuvwxyz'
const UPPER_KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function BoardBlock({
    open,
    activeSceneId,
    activeSceneRecord,
    presets,
    scenes,
    characters,
    onOpenChange,
    onSelectScene,
    onTogglePresetLink,
    onToggleCharacterLink,
    onJumpToEditor,
    canEscape,
    onEscape,
}: BoardBlockProps) {
    const blockRef = useRef<HTMLDivElement | null>(null)
    const colsRef = useRef<HTMLDivElement | null>(null)
    const [column, setColumn] = useState<0 | 1 | 2>(1)
    const [cursorIdx, setCursorIdx] = useState(0)
    const [curves, setCurves] = useState<readonly ConnectionCurve[]>([])

    const linkedPresetIds = useMemo(() => {
        if (!activeSceneRecord) return new Set<string>()
        return new Set(
            activeSceneRecord.flow
                .filter((entry): entry is { readonly kind: 'preset'; readonly presetId: string } => entry.kind === 'preset')
                .map(entry => entry.presetId),
        )
    }, [activeSceneRecord])

    const linkedCharIds = useMemo(
        () => new Set(activeSceneRecord?.characterIds ?? []),
        [activeSceneRecord],
    )

    const focusBoard = useCallback(() => {
        onOpenChange(true)
        requestAnimationFrame(() => blockRef.current?.focus())
    }, [onOpenChange])

    useFocusZone({
        id: 'board',
        title: '조합',
        slot: 'board',
        page: 'images',
        ref: blockRef,
        onFocus: focusBoard,
        canLeave: () => open || canEscape(),
        onLeave: () => {
            if (!open) return onEscape()
            onOpenChange(false)
            onJumpToEditor()
            return true
        },
    })

    // Recompute SVG cubic Bezier paths between connected Presets <-> Scenes <-> Characters.
    const measureCurves = useCallback(() => {
        const container = colsRef.current
        if (!open || !container) {
            setCurves([])
            return
        }
        const host = container.getBoundingClientRect()
        const rectOf = (selector: string) => {
            const el = container.querySelector<HTMLElement>(selector)
            if (!el) return null
            const r = el.getBoundingClientRect()
            return {
                left: r.left - host.left,
                right: r.right - host.left,
                midY: r.top - host.top + r.height / 2,
            }
        }
        const next: ConnectionCurve[] = []
        for (const scene of scenes.slice(0, 9)) {
            const sRect = rectOf(`[data-board-scene="${scene.id}"]`)
            if (!sRect) continue
            const isActive = scene.id === activeSceneId
            for (const presetId of scene.linkedPresetIds) {
                const pRect = rectOf(`[data-board-preset="${presetId}"]`)
                if (!pRect) continue
                const dx = Math.max(24, (sRect.left - pRect.right) * 0.5)
                next.push({
                    id: `p:${presetId}:${scene.id}`,
                    d: `M ${pRect.right} ${pRect.midY} C ${pRect.right + dx} ${pRect.midY}, ${sRect.left - dx} ${sRect.midY}, ${sRect.left} ${sRect.midY}`,
                    active: isActive,
                })
            }
            for (const charId of scene.linkedCharacterIds) {
                const cRect = rectOf(`[data-board-char="${charId}"]`)
                if (!cRect) continue
                const dx = Math.max(24, (cRect.left - sRect.right) * 0.5)
                next.push({
                    id: `c:${scene.id}:${charId}`,
                    d: `M ${sRect.right} ${sRect.midY} C ${sRect.right + dx} ${sRect.midY}, ${cRect.left - dx} ${cRect.midY}, ${cRect.left} ${cRect.midY}`,
                    active: isActive,
                })
            }
        }
        setCurves(next)
    }, [open, scenes, activeSceneId])

    useLayoutEffect(() => {
        measureCurves()
    }, [measureCurves, linkedPresetIds, linkedCharIds])

    useEffect(() => {
        if (!open) return
        const container = colsRef.current
        if (!container) return
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureCurves) : null
        observer?.observe(container)
        const onScroll = () => measureCurves()
        const scrollables = Array.from(container.querySelectorAll('.nb-board-col'))
        for (const col of scrollables) col.addEventListener('scroll', onScroll, { passive: true })
        return () => {
            observer?.disconnect()
            for (const col of scrollables) col.removeEventListener('scroll', onScroll)
        }
    }, [open, measureCurves])

    const colLengths = [presets.length, Math.min(9, scenes.length), characters.length] as const

    // In a narrow dock the three columns stack and scroll together, so the cursor has to be brought into view.
    useEffect(() => {
        if (!open) return
        colsRef.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' })
    }, [open, column, cursorIdx])

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!open) return
        if (event.nativeEvent.isComposing || event.keyCode === 229) return

        // Use event.code for quick index keys (a..z presets, 1..9 scenes, A..Z characters) so Korean IME/CapsLock stay reliable.
        if (!event.ctrlKey && !event.altKey && !event.metaKey) {
            if (/^Digit[1-9]$/.test(event.code)) {
                const idx = Number(event.code.slice(5)) - 1
                const target = scenes[idx]
                if (target) {
                    event.preventDefault()
                    onSelectScene(target.id)
                    return
                }
            }
            if (/^Key[A-Z]$/.test(event.code)) {
                const idx = event.code.charCodeAt(3) - 65
                if (event.shiftKey) {
                    const target = characters[idx]
                    if (target) {
                        event.preventDefault()
                        onToggleCharacterLink(target.id)
                        return
                    }
                } else {
                    const target = presets[idx]
                    if (target) {
                        event.preventDefault()
                        onTogglePresetLink(target.id)
                        return
                    }
                }
            }
        }

        const targetEl = event.target as HTMLElement | null
        const isItemButton = Boolean(targetEl?.closest('.nb-board-item'))
        const isNonItemInteractive = Boolean(targetEl?.closest('button, a, input, select, textarea')) && !isItemButton
        if (isNonItemInteractive && event.key !== 'Escape') return
        if (isItemButton && (event.key === ' ' || event.key === 'Enter')) return

        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
            event.preventDefault()
            const nextCol = ((column + (event.key === 'ArrowLeft' ? 2 : 1)) % 3) as 0 | 1 | 2
            setColumn(nextCol)
            setCursorIdx(prev => Math.min(prev, Math.max(0, colLengths[nextCol] - 1)))
        } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            setCursorIdx(prev => Math.min(Math.max(0, colLengths[column] - 1), prev + 1))
        } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setCursorIdx(prev => Math.max(0, prev - 1))
        } else if (event.key === ' ') {
            event.preventDefault()
            if (column === 0 && presets[cursorIdx]) onTogglePresetLink(presets[cursorIdx].id)
            else if (column === 1 && scenes[cursorIdx]) onSelectScene(scenes[cursorIdx].id)
            else if (column === 2 && characters[cursorIdx]) onToggleCharacterLink(characters[cursorIdx].id)
        } else if (event.key === 'Enter') {
            event.preventDefault()
            onOpenChange(false)
            onJumpToEditor()
        } else if (event.key === 'Escape') {
            event.preventDefault()
            onOpenChange(false)
            onJumpToEditor()
        }
    }

    return (
        <div
            ref={blockRef}
            data-block="board"
            data-open={open ? 'true' : undefined}
            className="nb-board-wrap"
            tabIndex={-1}
            onKeyDown={handleKeyDown}
        >
            <button
                type="button"
                className="nb-board-line"
                aria-expanded={open}
                onClick={() => {
                    const next = !open
                    onOpenChange(next)
                    if (next) workbenchFocusRegistry.goToZone('board', false)
                }}
            >
                <b>조합</b>
                <span>프리셋 {linkedPresetIds.size} · 캐릭터 {linkedCharIds.size}</span>
                <span className="ml-auto inline-flex items-center">
                    <ShortcutBadge actionId="zone.board" />
                </span>
            </button>

            {open && (
                <div className="nb-board-full" role="region" aria-label="조합 보드">
                    <div className="flex items-center gap-3">
                        <ZoneHead title="조합" zoneId="board" slot="board" className="shrink-0" />
                        <span className="min-w-0 truncate text-xs text-muted-foreground">
                            a–z 프리셋 연결 · 1–9 씬 전환 · Shift+A–Z 캐릭터 연결 · Esc 닫기
                        </span>
                        <button
                            type="button"
                            className="nb-act ml-auto min-h-7 px-2"
                            aria-label="조합 보드 닫기"
                            onClick={() => {
                                onOpenChange(false)
                                onJumpToEditor()
                            }}
                        >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <kbd className="nb-kbd">Esc</kbd>
                        </button>
                    </div>

                    <div ref={colsRef} className="nb-board-cols">
                        <svg className="nb-board-lines" aria-hidden="true">
                            {curves.map(curve => (
                                <path key={curve.id} d={curve.d} data-on={curve.active ? 'true' : undefined} />
                            ))}
                        </svg>

                        <div className="nb-board-col">
                            <h3>
                                <span>프리셋</span>
                                <em>{linkedPresetIds.size}</em>
                            </h3>
                            {presets.length === 0 ? (
                                <p className="px-2 text-xs text-muted-foreground">프리셋 없음</p>
                            ) : (
                                presets.map((preset, idx) => {
                                    const linked = linkedPresetIds.has(preset.id)
                                    return (
                                        <button
                                            key={preset.id}
                                            type="button"
                                            data-board-preset={preset.id}
                                            data-linked={linked ? 'true' : undefined}
                                            data-cursor={column === 0 && cursorIdx === idx ? 'true' : undefined}
                                            className="nb-board-item"
                                            onFocus={() => { setColumn(0); setCursorIdx(idx) }}
                                            onClick={() => onTogglePresetLink(preset.id)}
                                        >
                                            <kbd className="nb-kbd">{LOWER_KEYS[idx] ?? '·'}</kbd>
                                            <span className="truncate font-medium">{preset.name}</span>
                                            <span className="text-xs text-muted-foreground">{preset.folder}</span>
                                        </button>
                                    )
                                })
                            )}
                        </div>

                        <div className="nb-board-col">
                            <h3>
                                <span>씬</span>
                                <em>{scenes.length}</em>
                            </h3>
                            {scenes.slice(0, 9).map((scene, idx) => {
                                const current = scene.id === activeSceneId
                                return (
                                    <button
                                        key={scene.id}
                                        type="button"
                                        data-board-scene={scene.id}
                                        data-current={current ? 'true' : undefined}
                                        data-cursor={column === 1 && cursorIdx === idx ? 'true' : undefined}
                                        className="nb-board-item"
                                        onFocus={() => { setColumn(1); setCursorIdx(idx) }}
                                        onClick={() => onSelectScene(scene.id)}
                                    >
                                        <kbd className="nb-kbd">{idx + 1}</kbd>
                                        <span className="truncate font-semibold">{scene.name}</span>
                                        <span className="text-xs opacity-75">
                                            {scene.linkedPresetIds.length}/{scene.linkedCharacterIds.length}
                                        </span>
                                    </button>
                                )
                            })}
                        </div>

                        <div className="nb-board-col">
                            <h3>
                                <span>캐릭터</span>
                                <em>{linkedCharIds.size}</em>
                            </h3>
                            {characters.length === 0 ? (
                                <p className="px-2 text-xs text-muted-foreground">캐릭터 없음</p>
                            ) : (
                                characters.map((char, idx) => {
                                    const linked = linkedCharIds.has(char.id)
                                    return (
                                        <button
                                            key={char.id}
                                            type="button"
                                            data-board-char={char.id}
                                            data-linked={linked ? 'true' : undefined}
                                            data-cursor={column === 2 && cursorIdx === idx ? 'true' : undefined}
                                            className="nb-board-item"
                                            onFocus={() => { setColumn(2); setCursorIdx(idx) }}
                                            onClick={() => onToggleCharacterLink(char.id)}
                                        >
                                            <kbd className="nb-kbd">{UPPER_KEYS[idx] ?? '·'}</kbd>
                                            <span className="truncate font-medium">{char.name}</span>
                                            <span className="text-xs text-muted-foreground">{char.folder}</span>
                                        </button>
                                    )
                                })
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
