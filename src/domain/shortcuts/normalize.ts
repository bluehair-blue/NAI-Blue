/**
 * Single keyboard event normalizer, display formatter, and IME / blocked-key guards.
 *
 * Dependencies: types.ts (pure domain).
 * Interacts with: conflicts.ts, useShortcuts.ts, ShortcutBadge.tsx.
 * Why: matching, recording, and badge display share one event.code/event.key
 * normalizer so Korean IME layouts and Shift symbol shifts stay consistent.
 */

import type { KeyChord, KeyboardEventLike } from './types'

const MODIFIER_ONLY_KEYS = new Set([
    'Control',
    'Shift',
    'Alt',
    'Meta',
    'AltGraph',
    'OS',
])

const CODE_TO_PUNCTUATION: Readonly<Record<string, string>> = {
    Period: '.',
    Slash: '/',
    Comma: ',',
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Backquote: '`',
    Semicolon: ';',
    Quote: "'",
    Backslash: '\\',
}

const FUNCTIONAL_KEYS = new Set([
    'Enter',
    'Escape',
    'Backspace',
    'Delete',
    'Tab',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'F1',
    'F2',
    'F3',
    'F4',
    'F5',
    'F6',
    'F7',
    'F8',
    'F9',
    'F10',
    'F11',
    'F12',
])

const BLOCKED_CHORDS = new Set([
    'Alt+F4',
    'Alt+Space',
    'Alt+Tab',
    'F10',
    'Tab',
    'Shift+Tab',
    'Escape',
    'Enter',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
])

const WARNING_CHORDS = new Set([
    'Alt+Z',
    'Ctrl+Space',
    'Shift+Space',
])

const HARD_IME_MODE_KEYS = new Set([
    'HangulMode',
    'HanjaMode',
    'Lang1',
    'Lang2',
    'KanaMode',
    'Convert',
    'NonConvert',
    'Alphanumeric',
])

/**
 * True when the event is an OS/Korean IME mode switch key (always protected)
 * or an unmodified IME-consumed keyCode 229 / Process key.
 * Modifier chords like Ctrl+Enter remain allowed to resolve via event.code during Hangul composition.
 */
export function isImeProtectedKey(event: KeyboardEventLike): boolean {
    if (HARD_IME_MODE_KEYS.has(event.key)) return true
    if (event.code && HARD_IME_MODE_KEYS.has(event.code)) return true
    const hasCommandModifier = Boolean(event.ctrlKey || event.altKey)
    if (!hasCommandModifier && (event.keyCode === 229 || event.key === 'Process')) return true
    return false
}

/**
 * Only left Alt triggers Alt-peek so right Alt (한/영 on Korean keyboards, AltGr on EU layouts)
 * is never hijacked or prevented.
 */
export function isAltPeekKey(event: KeyboardEventLike): boolean {
    if (isImeProtectedKey(event)) return false
    if (event.ctrlKey || event.shiftKey || event.metaKey) return false
    return event.code === 'AltLeft'
}

/**
 * Normalizes a KeyboardEvent into a canonical KeyChord string.
 * Returns null for bare modifiers, IME-protected keys, or unmapped inputs.
 * Resolves Enter/NumpadEnter via event.code so Ctrl+Enter works even when Hangul IME
 * reports key='Process' and keyCode=229.
 */
export function normalizeKeyboardEvent(event: KeyboardEventLike, treatMetaAsCtrl = false): KeyChord | null {
    if (isImeProtectedKey(event)) return null
    if (MODIFIER_ONLY_KEYS.has(event.key)) return null

    // On Windows/Linux, bare Windows (Meta) combinations are OS shortcuts and must not alias Ctrl.
    if (event.metaKey && !treatMetaAsCtrl) return null

    const hasCtrl = Boolean(event.ctrlKey || (treatMetaAsCtrl && event.metaKey))
    const hasAlt = Boolean(event.altKey)
    const hasShift = Boolean(event.shiftKey)

    // Bare character keys must stand down while IME is actively composing text.
    if (event.isComposing && !hasCtrl && !hasAlt) return null

    const code = event.code ?? ''
    let baseKey: string | null = null

    if (code === 'Enter' || code === 'NumpadEnter') {
        baseKey = 'Enter'
    } else if (/^Key[A-Z]$/.test(code)) {
        baseKey = code.slice(3)
    } else if (/^Digit[0-9]$/.test(code)) {
        baseKey = code.slice(5)
    } else if (code in CODE_TO_PUNCTUATION) {
        baseKey = CODE_TO_PUNCTUATION[code]
    } else if (code === 'Space' || event.key === ' ') {
        baseKey = 'Space'
    } else if (FUNCTIONAL_KEYS.has(event.key)) {
        baseKey = event.key
    } else if (event.key.length === 1) {
        baseKey = /[a-z]/i.test(event.key) ? event.key.toUpperCase() : event.key
    }

    if (!baseKey) return null

    const prefix = `${hasCtrl ? 'Ctrl+' : ''}${hasAlt ? 'Alt+' : ''}${hasShift ? 'Shift+' : ''}`
    return `${prefix}${baseKey}`
}

export function normalizeChordString(raw: string): KeyChord | null {
    const trimmed = raw.trim()
    if (!trimmed) return null
    const parts = trimmed.split('+').map(part => part.trim()).filter(Boolean)
    if (parts.length === 0) return null

    let ctrl = false
    let alt = false
    let shift = false
    let base: string | null = null

    for (const part of parts) {
        const lower = part.toLowerCase()
        if (lower === 'ctrl' || lower === 'control' || lower === 'meta' || lower === 'cmd') {
            ctrl = true
        } else if (lower === 'alt') {
            alt = true
        } else if (lower === 'shift') {
            shift = true
        } else {
            base = part
        }
    }

    if (!base) return null
    if (base.toLowerCase() === 'esc') base = 'Escape'
    else if (base.toLowerCase() === 'space' || base === ' ') base = 'Space'
    else if (base.length === 1 && /[a-z]/i.test(base)) base = base.toUpperCase()
    else if (/^f([1-9]|1[0-2])$/i.test(base)) base = base.toUpperCase()

    return `${ctrl ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${base}`
}

const DISPLAY_TOKEN_MAP: Readonly<Record<string, string>> = {
    Escape: 'Esc',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    PageUp: 'PgUp',
    PageDown: 'PgDn',
    Delete: 'Del',
    Backspace: '⌫',
}

function splitDisplayTokens(chord: string): string[] {
    const trimmed = chord.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('+')) return [trimmed]

    const parts: string[] = []
    let rest = trimmed
    while (rest.length > 0) {
        const idx = rest.indexOf('+')
        if (idx === -1) {
            const tail = rest.trim()
            if (tail) parts.push(tail)
            break
        }
        const head = rest.slice(0, idx).trim()
        const after = rest.slice(idx + 1).trim()
        if (head) {
            parts.push(head)
            if (after === '+') {
                parts.push('+')
                break
            }
        }
        rest = after
    }
    return parts
}

/** Formats a canonical KeyChord for `<ShortcutBadge>` and legend display with spaced `+` separators. */
export function formatKeyChordDisplay(chord: KeyChord | null | undefined): string {
    if (!chord) return ''
    return splitDisplayTokens(chord)
        .map(part => DISPLAY_TOKEN_MAP[part] ?? part)
        .join(' + ')
}

export function isBlockedChord(chord: KeyChord, event?: Pick<KeyboardEventLike, 'metaKey' | 'ctrlKey'>): boolean {
    if (event?.metaKey && !event.ctrlKey) return true
    if (chord.startsWith('Meta+')) return true
    return BLOCKED_CHORDS.has(chord)
}

export function isWarningChord(chord: KeyChord): boolean {
    return WARNING_CHORDS.has(chord)
}

/** Global and block-jump shortcuts require Ctrl/Alt or a function key (F1-F12). */
export function hasRequiredModifierForGlobal(chord: KeyChord): boolean {
    if (chord.startsWith('Ctrl+') || chord.startsWith('Alt+')) return true
    return /^F([1-9]|1[0-2])$/.test(chord)
}
