import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
    BookmarkPlus,
    Dices,
    FileImage,
    FolderInput,
    FolderOpen,
    Info,
    Pencil,
    SlidersHorizontal,
    Trash2,
    UserPlus,
    Wand2,
} from 'lucide-react'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export type ImageContextActionId =
    | 'sendToTools'
    | 'saveAsScene'
    | 'saveAsPreset'
    | 'saveAsCharacter'
    | 'loadSettings'
    | 'applySeed'
    | 'rename'
    | 'move'
    | 'openFolder'
    | 'showInfo'
    | 'trash'

export interface ImageContextMenuItemSpec {
    readonly id: ImageContextActionId
    readonly label: string
    readonly group: 1 | 2 | 3 | 4 | 5
    readonly batchCapable?: boolean
    readonly destructive?: boolean
}

/**
 * Single authoritative 11-item image context menu specification shared by both
 * Gallery Images mode and History (`이 씬` & `대기열 결과`).
 */
export const IMAGE_CONTEXT_MENU_ITEMS: readonly ImageContextMenuItemSpec[] = Object.freeze([
    { id: 'sendToTools', label: '스마트 툴로 보내기', group: 1 },
    { id: 'saveAsScene', label: '씬으로 저장', group: 2 },
    { id: 'saveAsPreset', label: '프리셋으로 저장', group: 2 },
    { id: 'saveAsCharacter', label: '캐릭터로 저장', group: 2 },
    { id: 'loadSettings', label: '이 설정으로 편집', group: 3 },
    { id: 'applySeed', label: '이 시드 적용', group: 3 },
    { id: 'rename', label: '이름 변경', group: 4, batchCapable: true },
    { id: 'move', label: '이동', group: 4, batchCapable: true },
    { id: 'openFolder', label: '폴더 열기', group: 4 },
    { id: 'showInfo', label: '이미지 정보', group: 4 },
    { id: 'trash', label: '휴지통', group: 5, batchCapable: true, destructive: true },
])

export interface ImageContextMenuTarget {
    readonly anchorImageId: string
    readonly selectedImageIds: readonly string[]
    readonly hasMetadata: boolean
    readonly hasSeed: boolean
    readonly canOpenFolder: boolean
    readonly openerActionId?: 'gallery.contextMenu' | 'history.contextMenu'
    readonly x: number
    readonly y: number
}

export interface ImageContextMenuProps {
    readonly target: ImageContextMenuTarget | null
    readonly onAction: (action: ImageContextActionId, target: ImageContextMenuTarget) => void
    readonly onClose: () => void
}

function renderIcon(id: ImageContextActionId) {
    const cls = 'h-3.5 w-3.5 shrink-0 opacity-80'
    switch (id) {
        case 'sendToTools': return <Wand2 className={cls} aria-hidden="true" />
        case 'saveAsScene': return <FileImage className={cls} aria-hidden="true" />
        case 'saveAsPreset': return <BookmarkPlus className={cls} aria-hidden="true" />
        case 'saveAsCharacter': return <UserPlus className={cls} aria-hidden="true" />
        case 'loadSettings': return <SlidersHorizontal className={cls} aria-hidden="true" />
        case 'applySeed': return <Dices className={cls} aria-hidden="true" />
        case 'rename': return <Pencil className={cls} aria-hidden="true" />
        case 'move': return <FolderInput className={cls} aria-hidden="true" />
        case 'openFolder': return <FolderOpen className={cls} aria-hidden="true" />
        case 'showInfo': return <Info className={cls} aria-hidden="true" />
        case 'trash': return <Trash2 className={cls} aria-hidden="true" />
    }
}

export function isImageContextActionDisabled(
    id: ImageContextActionId,
    target: ImageContextMenuTarget,
): { readonly disabled: boolean; readonly reason?: string } {
    switch (id) {
        case 'saveAsScene':
        case 'saveAsPreset':
        case 'saveAsCharacter':
        case 'loadSettings':
            return target.hasMetadata
                ? { disabled: false }
                : { disabled: true, reason: '이미지에 생성 메타데이터가 없어요' }
        case 'applySeed':
            return target.hasSeed
                ? { disabled: false }
                : { disabled: true, reason: '시드 정보가 없어요' }
        case 'openFolder':
            return target.canOpenFolder
                ? { disabled: false }
                : { disabled: true, reason: '데스크톱 앱의 실제 파일에서만 사용할 수 있어요' }
        default:
            return { disabled: false }
    }
}

/**
 * Computes menu anchor coordinates from a focused DOM element when triggered by
 * keyboard (`M`, `Shift+F10`, or `ContextMenu`).
 */
export function getKeyboardMenuAnchor(el: HTMLElement | null): { readonly x: number; readonly y: number } {
    if (!el) {
        return {
            x: Math.round(window.innerWidth / 2 - 110),
            y: Math.round(window.innerHeight / 2 - 160),
        }
    }
    const rect = el.getBoundingClientRect()
    return {
        x: Math.round(rect.left + Math.min(rect.width * 0.5, 80)),
        y: Math.round(rect.top + Math.min(rect.height * 0.5, 48)),
    }
}

export function ImageContextMenu({ target, onAction, onClose }: ImageContextMenuProps) {
    const overlayId = useId()
    const menuRef = useRef<HTMLDivElement | null>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    const items = useMemo(() => {
        if (!target) return []
        const batchCount = target.selectedImageIds.length
        return IMAGE_CONTEXT_MENU_ITEMS.map(spec => {
            const state = isImageContextActionDisabled(spec.id, target)
            const suffix = spec.batchCapable && batchCount > 1 ? ` (${batchCount}장)` : ''
            return {
                ...spec,
                displayLabel: `${spec.label}${suffix}`,
                disabled: state.disabled,
                reason: state.reason,
            }
        })
    }, [target])

    const [cursor, setCursor] = useState(0)

    useEffect(() => {
        if (!target) return
        const firstEnabled = items.findIndex(item => !item.disabled)
        setCursor(firstEnabled >= 0 ? firstEnabled : 0)
    }, [target, items])

    useEffect(() => {
        if (!target) return
        const release = workbenchFocusRegistry.pushOverlay({
            id: overlayId,
            openerActionId: target.openerActionId ?? 'gallery.contextMenu',
            close: () => onCloseRef.current(),
        })
        requestAnimationFrame(() => menuRef.current?.focus())
        return release
    }, [target, overlayId])

    useEffect(() => {
        if (!target) return
        const handleOutside = (event: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                onCloseRef.current()
            }
        }
        const handleScrollOrResize = () => onCloseRef.current()
        window.addEventListener('mousedown', handleOutside, true)
        window.addEventListener('resize', handleScrollOrResize)
        return () => {
            window.removeEventListener('mousedown', handleOutside, true)
            window.removeEventListener('resize', handleScrollOrResize)
        }
    }, [target])

    if (!target || typeof document === 'undefined') return null

    const menuWidth = 224
    const menuHeight = 390
    const left = Math.min(Math.max(8, target.x), Math.max(8, window.innerWidth - menuWidth - 8))
    const top = Math.min(Math.max(8, target.y), Math.max(8, window.innerHeight - menuHeight - 8))

    const stepCursor = (delta: 1 | -1) => {
        if (items.length === 0) return
        let next = cursor
        for (let tries = 0; tries < items.length; tries += 1) {
            next = (next + delta + items.length) % items.length
            if (!items[next].disabled) {
                setCursor(next)
                return
            }
        }
    }

    return createPortal(
        <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label="이미지 메뉴"
            className="nb-ctx-menu"
            style={{ top, left }}
            onContextMenu={e => e.preventDefault()}
            onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    event.stopPropagation()
                    stepCursor(1)
                } else if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    event.stopPropagation()
                    stepCursor(-1)
                } else if (event.key === 'Home') {
                    event.preventDefault()
                    const first = items.findIndex(i => !i.disabled)
                    if (first >= 0) setCursor(first)
                } else if (event.key === 'End') {
                    event.preventDefault()
                    for (let i = items.length - 1; i >= 0; i -= 1) {
                        if (!items[i].disabled) { setCursor(i); break }
                    }
                } else if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    event.stopPropagation()
                    const picked = items[cursor]
                    if (picked && !picked.disabled) {
                        onClose()
                        onAction(picked.id, target)
                    }
                } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    onClose()
                }
            }}
        >
            {items.map((item, idx) => {
                const prevGroup = idx > 0 ? items[idx - 1].group : item.group
                const showDivider = idx > 0 && prevGroup !== item.group
                return (
                    <div key={item.id}>
                        {showDivider && <div className="nb-ctx-sep" role="separator" />}
                        <button
                            type="button"
                            role="menuitem"
                            disabled={item.disabled}
                            title={item.reason}
                            data-action={item.id}
                            data-current={idx === cursor && !item.disabled ? 'true' : undefined}
                            data-destructive={item.destructive ? 'true' : undefined}
                            className="nb-ctx-item"
                            onMouseEnter={() => {
                                if (!item.disabled) setCursor(idx)
                            }}
                            onClick={() => {
                                if (item.disabled) return
                                onClose()
                                onAction(item.id, target)
                            }}
                        >
                            {renderIcon(item.id)}
                            <span className="truncate">{item.displayLabel}</span>
                        </button>
                    </div>
                )
            })}
        </div>,
        document.body,
    )
}
