import { describe, expect, it } from 'vitest'
import {
    actionsCanOverlap,
    applyKeymapOverride,
    findDefaultKeymapDuplicates,
    findKeymapConflicts,
    resolveKeymap,
} from '@/domain/shortcuts/conflicts'
import {
    ACTION_BY_ID,
    DEFAULT_KEYMAP,
} from '@/domain/shortcuts/keymap'
import {
    formatKeyChordDisplay,
    isAltPeekKey,
    isImeProtectedKey,
    normalizeKeyboardEvent,
} from '@/domain/shortcuts/normalize'

describe('domain shortcuts keymap & conflicts', () => {
    it('has zero duplicate chords across simultaneously active default scopes', () => {
        expect(findDefaultKeymapDuplicates()).toEqual([])
    })

    it('uses Alt+G (not Alt+Z) for main zone jump and Ctrl+ArrowLeft/Right for center pagination', () => {
        expect(DEFAULT_KEYMAP['zone.main']).toBe('Alt+G')
        expect(DEFAULT_KEYMAP['pager.prev']).toBe('Ctrl+ArrowLeft')
        expect(DEFAULT_KEYMAP['pager.next']).toBe('Ctrl+ArrowRight')
        expect(formatKeyChordDisplay(DEFAULT_KEYMAP['pager.prev'])).toBe('Ctrl + ←')
        expect(formatKeyChordDisplay(DEFAULT_KEYMAP['pager.next'])).toBe('Ctrl + →')
        expect(formatKeyChordDisplay('Ctrl+Shift+ArrowRight')).toBe('Ctrl + Shift + →')
        expect(formatKeyChordDisplay('Ctrl++')).toBe('Ctrl + +')
        expect(formatKeyChordDisplay('+')).toBe('+')
        expect(formatKeyChordDisplay('+ / -')).toBe('+ / -')
        expect(formatKeyChordDisplay('Ctrl + S')).toBe('Ctrl + S')
        expect(formatKeyChordDisplay('F1')).toBe('F1')
    })

    it('allows gallery:scenes S and gallery:images S via exclusiveGroup while rejecting same-group duplicates', () => {
        expect(actionsCanOverlap(ACTION_BY_ID['gallery.selectMode'], ACTION_BY_ID['gallery.sortImage'])).toBe(false)
        expect(actionsCanOverlap(ACTION_BY_ID['gallery.toggleView'], ACTION_BY_ID['gallery.selectMode'])).toBe(true)

        const conflicts = findKeymapConflicts('gallery.toggleView', 'S', {})
        expect(conflicts.some(c => c.kind === 'action' && c.targetActionId === 'gallery.selectMode')).toBe(true)
    })

    it('keeps every editor key in the table so each can be reassigned', () => {
        expect(DEFAULT_KEYMAP['editor.enterSettings']).toBe('Alt+M')
        expect(DEFAULT_KEYMAP['editor.toggleScope']).toBeNull()
        expect(DEFAULT_KEYMAP['editor.toggleFlowMode']).toBe('Alt+O')
        expect(DEFAULT_KEYMAP['editor.charPosition']).toBe('Alt+P')
        for (const step of [1, 2, 3, 4, 5] as const) {
            const id = `editor.step${step}` as const
            expect(DEFAULT_KEYMAP[id]).toBe(`Alt+${step}`)
            expect(ACTION_BY_ID[id]).toMatchObject({ customizable: true, allowInInput: true })
        }
        const moved = applyKeymapOverride({}, 'editor.step5', 'Alt+9')
        expect(moved.ok).toBe(true)
        expect(resolveKeymap(moved.overrides).bindings['editor.step5']).toBe('Alt+9')
        // Alt+digits stay free of commands that work everywhere, so a step key never fires twice.
        expect(findKeymapConflicts('global.help', 'Alt+1', {}).some(c => c.kind === 'reserved')).toBe(true)
        expect(findKeymapConflicts('zone.left', 'Alt+1', {}).some(c => c.kind === 'reserved')).toBe(true)
    })

    it('leaves Alt+M with whatever a user had already put on it', () => {
        const { bindings } = resolveKeymap({ 'editor.savePreset': 'Alt+M' })
        expect(bindings['editor.savePreset']).toBe('Alt+M')
        expect(bindings['editor.enterSettings']).toBeNull()
    })

    it('detects conflicts between center-pager and center blocks (gallery, history, lib-list)', () => {
        const conflicts = findKeymapConflicts('pager.prev', 'PageUp', {})
        expect(conflicts.some(c => c.kind === 'action' && c.targetActionId === 'gallery.prevFolder')).toBe(true)
    })

    it('rejects blocked OS keys, reserved fixed keys, and unmodified global/zone-jump keys', () => {
        expect(findKeymapConflicts('global.help', 'Alt+F4', {}).some(c => c.kind === 'blocked')).toBe(true)
        expect(findKeymapConflicts('zone.left', 'K', {}).some(c => c.kind === 'modifier-required')).toBe(true)
        expect(findKeymapConflicts('gallery.toggleView', '5', {}).some(c => c.kind === 'reserved')).toBe(true)
        expect(findKeymapConflicts('gallery.toggleView', 'Ctrl+1', {}).some(c => c.kind === 'reserved')).toBe(true)
        expect(findKeymapConflicts('zone.main', 'Alt+Z', {}).some(c => c.kind === 'warning')).toBe(true)
    })

    it('supports both replace and swap (맞바꾸기) conflict resolutions', () => {
        const replaced = applyKeymapOverride({}, 'gallery.toggleView', 'I', 'replace')
        expect(replaced.ok).toBe(true)
        const resolvedReplaced = resolveKeymap(replaced.overrides).bindings
        expect(resolvedReplaced['gallery.toggleView']).toBe('I')
        expect(resolvedReplaced['gallery.toggleMode']).toBeNull()

        const swapped = applyKeymapOverride({}, 'gallery.toggleView', 'I', 'swap')
        expect(swapped.ok).toBe(true)
        const resolvedSwapped = resolveKeymap(swapped.overrides).bindings
        expect(resolvedSwapped['gallery.toggleView']).toBe('I')
        expect(resolvedSwapped['gallery.toggleMode']).toBe('V')
    })

    it('prioritizes user overrides on upgrade collisions and leaves colliding default unassigned', () => {
        // Suppose user bound zone.left to 'Alt+G' (default of zone.main, which is not overridden).
        const resolved = resolveKeymap({ 'zone.left': 'Alt+G' })
        expect(resolved.bindings['zone.left']).toBe('Alt+G')
        expect(resolved.bindings['zone.main']).toBeNull()
        expect(resolved.upgradeConflicts).toEqual([
            {
                actionId: 'zone.main',
                defaultKey: 'Alt+G',
                blockedByActionId: 'zone.left',
                userKey: 'Alt+G',
            },
        ])
    })

    it('normalizes via event.code for Korean layouts, protects HangulMode/AltRight, and allows Ctrl+Enter during composition', () => {
        // Korean IME layout pressing physical 'G' with Alt produces key='ㅎ', code='KeyG'
        expect(normalizeKeyboardEvent({ key: 'ㅎ', code: 'KeyG', altKey: true })).toBe('Alt+G')
        // Bare Hangul/Hanja keys are never matched or treated as Alt-peek
        expect(isImeProtectedKey({ key: 'HangulMode', code: 'HangulMode' })).toBe(true)
        expect(isImeProtectedKey({ key: 'Process', code: 'KeyA', keyCode: 229 })).toBe(true)
        expect(isAltPeekKey({ key: 'Alt', code: 'AltLeft', altKey: true })).toBe(true)
        expect(isAltPeekKey({ key: 'Alt', code: 'AltRight', altKey: true })).toBe(false)
        expect(isAltPeekKey({ key: 'HangulMode', code: 'Lang1', altKey: true })).toBe(false)

        // Bare key during IME composition yields null, while Ctrl+Enter (including key='Process', keyCode=229) remains matchable via event.code
        expect(normalizeKeyboardEvent({ key: 'ㅅ', code: 'KeyT', isComposing: true })).toBeNull()
        expect(normalizeKeyboardEvent({ key: 'Enter', code: 'Enter', ctrlKey: true, isComposing: true })).toBe('Ctrl+Enter')
        expect(normalizeKeyboardEvent({ key: 'Process', code: 'Enter', ctrlKey: true, isComposing: true, keyCode: 229 })).toBe('Ctrl+Enter')
        expect(normalizeKeyboardEvent({ key: 'Process', code: 'Enter', isComposing: true, keyCode: 229 })).toBeNull()

        // Windows Meta (Win) key does not alias Ctrl on non-macOS
        expect(normalizeKeyboardEvent({ key: 'g', code: 'KeyG', metaKey: true }, false)).toBeNull()
        expect(normalizeKeyboardEvent({ key: 'g', code: 'KeyG', metaKey: true }, true)).toBe('Ctrl+G')
    })

    it('rejects unparseable chords and prevents swap from creating a third-party duplicate', () => {
        const unparseable = applyKeymapOverride({}, 'gallery.toggleView', '   ', 'replace')
        expect(unparseable.ok).toBe(false)

        // Swapping a block key (V) onto a global action (Ctrl+/) cannot hand bare V back to the global scope
        const swapGlobal = applyKeymapOverride({}, 'gallery.toggleView', 'Ctrl+/', 'swap')
        expect(swapGlobal.ok).toBe(true)
        const resolved = resolveKeymap(swapGlobal.overrides).bindings
        expect(resolved['gallery.toggleView']).toBe('Ctrl+/')
        expect(resolved['global.toggleHintMode']).toBeNull()
    })
})
