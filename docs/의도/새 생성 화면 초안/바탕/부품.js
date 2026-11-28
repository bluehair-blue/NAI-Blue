// 모든 블록이 함께 쓰는 작은 부품: DOM 찾기, 글자 다듬기, 아이콘, 알림, 겹쳐 뜨는 창.
// 앱에서는 src/components/ui의 부품과 lucide 아이콘이 이 자리를 맡는다.
window.NB = { blocks: {} }
;(NB => {
    NB.$ = (selector, root = document) => root.querySelector(selector)
    NB.$$ = (selector, root = document) => [...root.querySelectorAll(selector)]
    NB.clone = value => JSON.parse(JSON.stringify(value))
    NB.clamp = (value, min, max) => Math.max(min, Math.min(max, value))
    NB.uid = prefix => `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
    NB.esc = text => String(text).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
    NB.count = value => Number(value).toLocaleString('ko-KR')
    /** A rough duration for people: "약 40초", "약 12분", "약 2시간 5분". */
    NB.span = ms => {
        const minutes = Math.round(ms / 60000)
        return ms < 60000 ? `약 ${Math.max(1, Math.round(ms / 1000))}초` : minutes < 60 ? `약 ${minutes}분` : `약 ${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ''}`
    }
    NB.cut = (text, length = 56) => {
        const flat = String(text).trim().replace(/\s+/g, ' ')
        return flat.length > length ? `${flat.slice(0, length)}…` : flat
    }

    // 글자 없이도 뜻이 통하는 것만 아이콘으로 둔다. 앱의 고유 낱말(씬, 프리셋, 대기열)은 글자로 남긴다.
    const ICONS = {
        grid: '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>',
        list: '<path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.6 4h.4M2.6 8h.4M2.6 12h.4"/>',
        folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
        drive: '<rect x="2" y="4" width="12" height="8" rx="1.5"/><path d="M4.5 9.5h.4M7 9.5h4.5"/>',
        chevron: '<path d="M6 3.5 10.5 8 6 12.5"/>',
        search: '<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.3 3.3"/>',
        gear: '<circle cx="8" cy="8" r="4.2"/><circle cx="8" cy="8" r="1.5"/><path stroke-width="2.2" stroke-linecap="butt" d="M8 1.6v2.2M8 12.2v2.2M1.6 8h2.2M12.2 8h2.2M3.47 3.47l1.56 1.56M10.97 10.97l1.56 1.56M12.53 3.47l-1.56 1.56M5.03 10.97l-1.56 1.56"/>',
        play: '<path fill="currentColor" stroke="none" d="M4.5 2.8v10.4L13 8z"/>',
        stop: '<rect fill="currentColor" stroke="none" x="3.5" y="3.5" width="9" height="9" rx="1.2"/>',
        noimage: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><circle cx="5.6" cy="6.5" r="1"/><path d="M2.5 11.5l3.2-3 2.3 2 2.2-2.3 3.3 3.3"/>',
        portrait: '<rect x="4.5" y="2" width="7" height="12" rx="1"/>',
        landscape: '<rect x="2" y="4.5" width="12" height="7" rx="1"/>',
        square: '<rect x="3" y="3" width="10" height="10" rx="1"/>',
        plus: '<path d="M8 3v10M3 8h10"/>',
        swap: '<path d="M3 5.5h10l-2.5-2.5M13 10.5H3l2.5 2.5"/>',
        minus: '<path d="M3 8h10"/>',
        close: '<path d="M4 4l8 8M12 4l-8 8"/>',
        expand: '<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>',
        pencil: '<path d="M2.8 13.2l.7-3 7.2-7.2a1.5 1.5 0 0 1 2.2 2.2l-7.2 7.2zM9.6 4.1l2.3 2.3"/>',
        left: '<path d="M10 3.5 5.5 8 10 12.5"/>',
        up: '<path d="M3.5 10 8 5.5 12.5 10"/>',
        down: '<path d="M3.5 6 8 10.5 12.5 6"/>',
        check: '<path d="M3 8.5l3.2 3.2L13 5"/>',
        retry: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>',
    }
    /** `label` makes the icon speak for itself to screen readers and on hover; without it the icon is decoration. */
    NB.icon = (name, label) => `<svg class="icon" viewBox="0 0 16 16" ${label ? `role="img" aria-label="${NB.esc(label)}"` : 'aria-hidden="true"'}>${label ? `<title>${NB.esc(label)}</title>` : ''}${ICONS[name]}</svg>`
    NB.kbd = (...keys) => keys.map(key => `<kbd>${key}</kbd>`).join('')

    const hideToast = () => {
        clearTimeout(NB.toast.timer)
        delete NB.$('#toast')?.dataset.show
        NB.toast.undo = null
    }
    /** `undo` adds a "되돌리기" button (Ctrl+Z does the same while the message shows) and keeps the message up longer. */
    NB.toast = (message, undo) => {
        const el = NB.$('#toast') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' }))
        el.innerHTML = NB.esc(message) + (undo ? '<button type="button" tabindex="-1" class="act" data-do="toast-undo">되돌리기<kbd>Ctrl+Z</kbd></button>' : '')
        el.dataset.show = ''
        clearTimeout(NB.toast.timer)
        NB.toast.undo = undo ?? null
        NB.toast.timer = setTimeout(hideToast, undo ? 7000 : 2200)
    }
    /** Takes the undo offer down when what it would undo no longer stands. */
    NB.dropUndo = () => { if (NB.toast.undo) hideToast() }
    NB.undoToast = () => {
        const run = NB.toast.undo
        if (!run) return false
        hideToast()
        run()
    }

    // 창을 띄운 키를 다시 누르면 닫힌다(F2, Alt+N). 키는 입력.js가 알려 준다. 포인터로는 창 밖을 누르면 닫히는데, 띄운 버튼이 그 자리에 있다.
    // 겹쳐 뜨는 창은 하나만 뜬다. 떠 있는 동안 블록의 키는 듣지 않는다(키.js가 NB.overlayOpen을 본다).
    let overlay = null
    NB.overlayOpen = () => Boolean(overlay)
    NB.overlayOpener = key => { if (overlay && !overlay.opener) overlay.opener = key }
    NB.closeOverlay = () => {
        if (!overlay) return
        overlay.el.remove()
        const { back, onClose } = overlay
        overlay = null
        back?.focus()
        onClose?.()
    }
    /** `onKey(event)` receives every key pressed inside the overlay except Escape, which always closes it. `onClose` runs however it closes. */
    NB.openOverlay = (html, onKey, onClose) => {
        NB.closeOverlay()
        const el = document.createElement('div')
        el.className = 'overlay'
        // 창 안의 글자를 눌러 칸에서 포커스가 빠져도 키가 이 창에 닿도록, 창 자체가 포커스를 받을 수 있게 한다.
        el.tabIndex = -1
        el.innerHTML = html
        el.addEventListener('mousedown', event => { if (event.target === el) NB.closeOverlay() })
        el.addEventListener('keydown', event => {
            event.stopPropagation()
            if (event.isComposing || event.keyCode === 229) return
            if (event.key === 'Escape') { NB.closeOverlay(); return }
            // onKey가 true를 돌려주면 그 키는 창이 썼다(같은 키라도 닫지 않는다).
            if (onKey?.(event) === true) return
            if (overlay?.opener && NB.keyName(event) === overlay.opener) { event.preventDefault(); NB.closeOverlay() }
        })
        overlay = { el, back: document.activeElement, onClose, opener: '' }
        document.body.append(el)
        return el
    }
})(window.NB)
