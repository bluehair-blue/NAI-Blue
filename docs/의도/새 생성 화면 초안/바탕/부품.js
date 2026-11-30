// 모든 블록이 함께 쓰는 공용 유틸리티: DOM 조회, 텍스트 포맷, 아이콘, 토스트 알림, 모달 오버레이, 메뉴, 떠 있는 카드, 페이지 넘김.
// 실제 앱에서는 src/components/ui 컴포넌트와 lucide 아이콘으로 대체한다.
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

    // ---- 멀티라인 텍스트 입력 칸 ------------------------------------------------
    // 평소에는 짧은 글이면 내용만큼, 길면 4줄까지만 표시하고 우측 하단에 '+N줄'을 띄워 다른 필드를 밀어내지 않게 한다.
    // 포커스해 편집할 때는 제자리에서 전체 높이로 펼쳐지며(아래 필드가 밀려 내려가므로 다른 필드를 가리지 않는다),
    // 펼친 높이가 스크롤 영역의 70%를 넘을 때만 내부 스크롤을 허용한다.
    const IDLE_LINES = 4
    // 입력 칸 너비가 바뀌면(시트 리사이즈·창 크기 변경) 줄바꿈 수가 달라지므로 다시 계산한다. 높이만 바뀐 경우는 자체 조절 결과이므로 무시한다.
    const widths = new WeakMap()
    const watcher = new ResizeObserver(entries => {
        for (const { target } of entries) if (widths.get(target) !== target.offsetWidth) NB.fitText(target)
    })
    /** Sizes a text box to its text; `editing` says whether it holds the focus (pass it when the focus is just about to leave). */
    NB.fitText = (field, editing = document.activeElement === field) => {
        if (field.tagName !== 'TEXTAREA' || field.hasAttribute('data-flow-seg') || field.hasAttribute('data-pe')) return
        if (!widths.has(field)) watcher.observe(field)
        widths.set(field, field.offsetWidth)
        if (field.offsetParent === null) return
        const style = getComputedStyle(field)
        const line = parseFloat(style.lineHeight) || 24
        const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
        const frame = border + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
        // 숨겨진 줄 수는 감싸는 .field에 표시한다. .field로 감싸지 않은 입력 칸(캐릭터 줄)은 접지 않고 항상 전체 높이를 표시한다.
        const holder = field.parentElement.closest('.field')
        const room = Math.max(line * 6 + frame, (field.closest('[data-block], .panel')?.clientHeight ?? innerHeight) * 0.7)
        field.style.height = 'auto'
        const full = field.scrollHeight + border
        const height = Math.min(full, editing ? room : holder ? line * IDLE_LINES + frame : full)
        field.style.height = `${height}px`
        field.style.overflowY = editing && full > room ? 'auto' : 'hidden'
        if (!editing) field.scrollTop = 0
        const more = Math.round((full - height) / line)
        if (holder) { if (!editing && more > 0) holder.dataset.more = more; else delete holder.dataset.more }
    }
    let byPointer = false
    document.addEventListener('mousedown', () => { byPointer = true; setTimeout(() => { byPointer = false }) }, true)
    document.addEventListener('input', event => NB.fitText(event.target))
    document.addEventListener('focusin', event => {
        const field = event.target
        if (field.tagName !== 'TEXTAREA') return
        NB.fitText(field, true)
        // 키보드로 포커스가 이동했을 때는 펼쳐진 입력 칸이 화면 안에 들어오도록 스크롤한다. 마우스 클릭 시에는 클릭한 위치가 튀지 않게 유지한다.
        if (!byPointer) field.scrollIntoView({ block: 'nearest' })
    })
    document.addEventListener('focusout', event => {
        const field = event.target
        if (field.tagName !== 'TEXTAREA') return
        const before = field.offsetHeight
        NB.fitText(field, false)
        // 위쪽 입력 칸이 접히며 높이가 줄어든 만큼 스크롤을 보정해, 아래에서 새로 포커스를 받는 칸이 화면에서 튀지 않게 한다.
        const next = event.relatedTarget
        const scroller = field.closest('[data-block="editor"], .panel')
        if (scroller && next && field.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING) scroller.scrollTop -= before - field.offsetHeight
    })

    // 텍스트 없이도 의미가 통하는 항목만 아이콘으로 두고, 앱 고유 용어(씬, 프리셋, 대기열)는 텍스트로 표기한다.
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
        help: '<circle cx="8" cy="8" r="6"/><path d="M6.2 6.4a1.9 1.9 0 1 1 2.7 1.7c-.6.3-.9.7-.9 1.3M8 11.5v.1"/>',
        retry: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>',
        trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v3.5M9.2 7v3.5"/>',
        copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.2"/><path d="M10.5 3.5v-1h-8v8h1"/>',
        star: '<path d="M8 2.2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4L2.2 6.5l4-.6z"/>',
        lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.2"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
        save: '<path d="M8 2.5v7.5M4.8 7.2 8 10.4l3.2-3.2M3 13h10"/>',
        open: '<path d="M8 10.5V3M4.8 6.2 8 3l3.2 3.2M3 13h10"/>',
    }
    /** `label` makes the icon speak for itself to screen readers and on hover; without it the icon is decoration. */
    NB.icon = (name, label) => `<svg class="icon" viewBox="0 0 16 16" ${label ? `role="img" aria-label="${NB.esc(label)}"` : 'aria-hidden="true"'}>${label ? `<title>${NB.esc(label)}</title>` : ''}${ICONS[name]}</svg>`
    NB.kbd = (...keys) => keys.map(key => `<kbd>${key}</kbd>`).join('')

    const hideToast = () => {
        clearTimeout(NB.toast.timer)
        delete NB.$('#toast')?.dataset.show
        NB.toast.undo = null
    }
    NB.hideToast = hideToast
    /** `undo` adds a "되돌리기" button (Ctrl+Z does the same while the message shows) and keeps the message up longer. */
    NB.toast = (message, undo) => {
        const el = NB.$('#toast') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'toast' }))
        el.innerHTML = `<button type="button" tabindex="-1" class="icon-btn toast-close" data-do="toast-close" data-keep-focus>${NB.icon('close', '알림 닫기')}</button><span>${NB.esc(message)}</span>`
            + (undo ? '<button type="button" tabindex="-1" class="act" data-do="toast-undo">되돌리기<kbd>Ctrl+Z</kbd></button>' : '')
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

    // 모달을 연 단축키를 다시 누르면 닫힌다(F2, Alt+N). 단축키 정보는 입력.js가 넘겨준다. 마우스로는 배경(바깥 영역)을 클릭해 닫는다.
    // 모달 오버레이는 한 번에 하나만 열리며, 열려 있는 동안에는 하위 블록의 단축키가 동작하지 않는다(입력.js가 NB.overlayOpen을 확인).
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
    /**
     * `onKey(event)` receives every key pressed inside the overlay except Escape, which always closes it. `onClose` runs however it closes.
     * `className` replaces the dimmed backdrop's class (a menu uses a clear one).
     */
    NB.openOverlay = (html, onKey, onClose, className = 'overlay') => {
        NB.closeOverlay()
        const el = document.createElement('div')
        el.className = className
        // 모달 내부 텍스트를 클릭해 입력 칸에서 포커스가 빠져도 키 이벤트가 모달에 전달되도록 tabindex를 부여한다.
        el.tabIndex = -1
        el.innerHTML = html
        el.addEventListener('mousedown', event => { if (event.target === el) NB.closeOverlay() })
        el.addEventListener('keydown', event => {
            event.stopPropagation()
            if (event.isComposing || event.keyCode === 229) return
            if (event.key === 'Escape') { NB.closeOverlay(); return }
            // onKey가 true를 반환하면 모달이 해당 키를 소비한 것이므로(열기 키와 같더라도) 닫지 않는다.
            if (onKey?.(event) === true) return
            if (overlay?.opener && NB.keyName(event) === overlay.opener) { event.preventDefault(); NB.closeOverlay() }
        })
        overlay = { el, back: document.activeElement, onClose, opener: '' }
        document.body.append(el)
        return el
    }

    // ---- 떠 있는 것의 자리 ---------------------------------------------------------
    const EDGE = 8
    /** Puts a fixed box at a point, or beside a rectangle (`side` 'below' | 'left'), kept inside the window. */
    const place = (box, at, side) => {
        const { offsetWidth: width, offsetHeight: height } = box
        let left, top
        if (!at.width && !at.height) {
            // 포인터 자리: 오른쪽 아래로 펴고, 창 밖으로 나가면 반대쪽으로 편다.
            left = at.left + width > innerWidth - EDGE ? at.left - width : at.left
            top = at.top + height > innerHeight - EDGE ? at.top - height : at.top
        } else if (side === 'left') {
            left = at.left - width - EDGE >= EDGE ? at.left - width - EDGE : at.right + EDGE
            top = at.top + at.height / 2 - height / 2
        } else {
            left = at.left
            top = at.bottom + height + 4 > innerHeight - EDGE && at.top - height - 4 >= EDGE ? at.top - height - 4 : at.bottom + 4
        }
        box.style.left = `${clampTo(left, innerWidth - width)}px`
        box.style.top = `${clampTo(top, innerHeight - height)}px`
    }
    const clampTo = (value, max) => Math.max(EDGE, Math.min(max - EDGE, value))
    const rectOf = at => at instanceof Element ? at.getBoundingClientRect() : { left: at.x, top: at.y, right: at.x, bottom: at.y, width: 0, height: 0 }

    // ---- 메뉴 ------------------------------------------------------------------
    /**
     * A small list to pick from, at the pointer (`at` = { x, y }) or under an element (`at` = Element): the right-click menu, the preset finder.
     * `items` are { label, hint?, keys?, disabled? } or '-' for a line between groups. ↑ ↓ move, Enter or a click picks, Esc closes.
     * options: `onPick(item, index)`, `onClose()`, `search` (a filter box on top, with `placeholder` and `empty` for no match),
     * `modal` (default true: opens like the other overlays, so NB.overlayOpen() locks the keymap until it closes).
     * With `modal: false` the menu takes no focus; the caller passes its keydowns to `handle.key(event)`, which returns true for the keys it used.
     * Returns { el, close(), key(event), update(items) }.
     */
    NB.menu = (items, at, options = {}) => {
        const { onPick, onClose, search = false, placeholder = '찾기', empty = '찾는 것이 없어요', modal = true } = options
        let all = items
        let shown = []
        let cursor = 0
        let closed = false
        const html = `<div class="pop" role="menu">${search ? `<input class="pop-find" placeholder="${NB.esc(placeholder)}" spellcheck="false">` : ''}<div class="pop-list"></div></div>`
        let el
        const close = () => {
            if (closed) return
            closed = true
            if (modal) NB.closeOverlay()
            else { el.remove(); document.removeEventListener('mousedown', outside, true); onClose?.() }
        }
        const box = () => modal ? NB.$('.pop', el) : el
        const choosable = () => shown.filter(entry => entry.item !== '-' && !entry.item.disabled)
        const draw = () => {
            const list = NB.$('.pop-list', box())
            const needle = search ? NB.$('.pop-find', box()).value.trim().toLowerCase() : ''
            shown = all.map((item, index) => ({ item, index }))
                .filter(({ item }) => !needle ? true : item !== '-' && `${item.label} ${item.hint ?? ''}`.toLowerCase().includes(needle))
            cursor = NB.clamp(cursor, 0, Math.max(0, choosable().length - 1))
            const current = choosable()[cursor]
            list.innerHTML = shown.length ? shown.map(entry => entry.item === '-' ? '<hr>'
                : `<button type="button" tabindex="-1" class="pop-item" role="menuitem" data-index="${entry.index}" ${entry === current ? 'data-current' : ''} ${entry.item.disabled ? 'aria-disabled="true"' : ''}>
                    <span>${NB.esc(entry.item.label)}</span>${entry.item.hint ? `<small>${NB.esc(entry.item.hint)}</small>` : ''}${entry.item.keys ? `<kbd>${NB.esc(entry.item.keys)}</kbd>` : ''}</button>`).join('')
                : `<p class="pop-none">${NB.esc(empty)}</p>`
            NB.$('[data-current]', list)?.scrollIntoView({ block: 'nearest' })
        }
        const pick = entry => {
            if (!entry || entry.item === '-' || entry.item.disabled) return
            close()
            onPick?.(entry.item, entry.index)
        }
        const key = event => {
            if (closed || event.isComposing) return false
            const name = event.key
            const count = choosable().length
            if (name === 'ArrowDown' || name === 'ArrowUp') { cursor = count ? (cursor + (name === 'ArrowDown' ? 1 : -1) + count) % count : 0; draw() }
            // 글을 적는 칸(찾기 칸, 비모달로 붙은 입력 칸)에서는 Home·End가 캐럿을 옮겨야 한다.
            else if ((name === 'Home' || name === 'End') && modal && !search) { cursor = name === 'Home' ? 0 : count - 1; draw() }
            else if (name === 'Enter' && count) pick(choosable()[cursor])
            else if (name === 'Escape' && !modal) close()
            else return false
            event.preventDefault()
            return true
        }
        const outside = event => { if (!el.contains(event.target)) close() }
        if (modal) {
            el = NB.openOverlay(html, key, () => { closed = true; onClose?.() }, 'overlay clear')
            el.addEventListener('contextmenu', event => { event.preventDefault(); if (event.target === el) close() })
        } else {
            el = Object.assign(document.createElement('div'), { innerHTML: html }).firstElementChild
            document.body.append(el)
            document.addEventListener('mousedown', outside, true)
        }
        const root = box()
        // 메뉴 안의 누름은 입력 칸의 포커스를 빼앗지 않고, 고르기는 버튼에서 손을 뗄 때 한다.
        root.addEventListener('mousedown', event => { if (event.target.closest('.pop-item')) event.preventDefault() })
        root.addEventListener('click', event => { const button = event.target.closest('.pop-item'); if (button) pick(shown.find(entry => entry.index === +button.dataset.index)) })
        root.addEventListener('mousemove', event => {
            const button = event.target.closest('.pop-item:not([aria-disabled])')
            const index = button ? choosable().findIndex(entry => entry.index === +button.dataset.index) : -1
            if (index >= 0 && index !== cursor) { cursor = index; for (const other of NB.$$('.pop-item', root)) other.toggleAttribute('data-current', other === button) }
        })
        // 목록 길이가 바뀌면(찾기, 늦게 붙는 후보) 창 안에 들도록 자리를 다시 잡는다.
        const redraw = () => { draw(); place(root, rectOf(at), 'below') }
        if (search) NB.$('.pop-find', root).addEventListener('input', () => { cursor = 0; redraw() })
        redraw()
        if (modal) (search ? NB.$('.pop-find', root) : el).focus()
        return { el: root, close, key, update(next) { if (!closed) { all = next; redraw() } } }
    }

    // ---- 떠 있는 카드 -------------------------------------------------------------
    // 한 번에 하나만 뜬다(대표 이미지 썸네일, 캐릭터 위치 격자). 붙은 요소의 왼쪽에, 자리가 없으면 오른쪽에 둔다.
    let card = null
    /** Shows a small card beside `anchor` holding `html`; returns its element. Clicks inside it go through `data-do` like anywhere else. */
    NB.floatCard = (anchor, html, className = '') => {
        NB.hideCard()
        card = Object.assign(document.createElement('div'), { className: `float-card ${className}`.trim(), innerHTML: html })
        document.body.append(card)
        place(card, anchor.getBoundingClientRect(), 'left')
        return card
    }
    NB.hideCard = () => { card?.remove(); card = null }
    NB.cardOpen = () => Boolean(card)

    // ---- 페이지 넘김 ----------------------------------------------------------------
    /** Cuts one page out of a list: `page` starts at 1, `size` comes from the caller. Returns { items, page, pages, total }. */
    NB.paginate = (list, page, size) => {
        const pages = Math.max(1, Math.ceil(list.length / size))
        const now = NB.clamp(Math.round(page) || 1, 1, pages)
        return { items: list.slice((now - 1) * size, now * size), page: now, pages, total: list.length }
    }
    /**
     * The page turner: previous, "page / pages", next. The buttons run `data-do="<action>"` with the page to go to as `data-arg`.
     * `prevKey` and `nextKey` show the keys that do the same. Nothing is drawn for a single page.
     */
    NB.pager = ({ page, pages, action, prevKey = '', nextKey = '' }) => pages <= 1 ? '' : `<div class="pager">
        <button type="button" tabindex="-1" class="pager-btn" data-do="${action}" data-arg="${Math.max(1, page - 1)}" data-keep-focus ${page <= 1 ? 'aria-disabled="true"' : ''}>${NB.icon('left', '이전 페이지')}${prevKey ? NB.kbd(prevKey) : ''}</button>
        <span class="pager-at"><b>${NB.count(page)}</b> / ${NB.count(pages)}</span>
        <button type="button" tabindex="-1" class="pager-btn" data-do="${action}" data-arg="${Math.min(pages, page + 1)}" data-keep-focus ${page >= pages ? 'aria-disabled="true"' : ''}>${nextKey ? NB.kbd(nextKey) : ''}${NB.icon('chevron', '다음 페이지')}</button></div>`
})(window.NB)
