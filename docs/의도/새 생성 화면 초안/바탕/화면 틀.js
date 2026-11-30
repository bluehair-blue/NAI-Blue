// 이미지·생산 외 카테고리 화면들이 함께 쓰는 틀: 왼쪽 목록 블록, 값 입력 칸 묶음(양식), 커서·여러 개 고르기, 빈 블록의 진행 순서 안내, 확인 창.
// 화면 블록(블록/*.js)은 이 틀로 목록과 칸을 만들고 값의 읽기·쓰기만 각자 정한다. 입력.js(NB.zone·bind·on) 뒤에 로드한다.
// 실제 앱에서는 공용 React 컴포넌트(목록, 폼 필드, 다이얼로그)와 폼 훅으로 대체한다.
;(NB => {
    const { $, $$, esc, icon } = NB

    // ---- 화면 묶음(.pg) 공통 조각 ---------------------------------------------
    /** Buttons for the blocks a narrow window folds away; `pairs` is [[zone, label]]. Shown only when folded (배치.css). */
    NB.openers = (...pairs) => pairs.map(([zone, label]) => `<button type="button" tabindex="-1" class="act pg-open" data-do="go" data-arg="${zone}">${label}${NB.zoneKey(zone, false)}</button>`).join('')
    NB.floatClose = home => `<button type="button" tabindex="-1" class="icon-btn float-close" data-do="go" data-arg="${home}">${icon('close', '닫기')}</button>`
    /** `leave` for a block that a narrow window shows over the others: its own key pressed again closes it. */
    NB.floating = (el, home) => () => getComputedStyle(el).position === 'fixed' ? NB.go(home) : false
    /** The how-to an empty block shows, in the order the work is done. `steps` is [[title, html]]. */
    NB.guide = (title, steps, note = '') => `<div class="guide"><h3>${title}</h3><ol>${steps.map(([name, text]) => `<li><b>${name}</b><p>${text}</p></li>`).join('')}</ol>${note ? `<p class="none">${note}</p>` : ''}</div>`
    /**
     * Shows a block's how-to over its content rather than in its place, so what was there stays drawn underneath
     * (the look test blurs it). `html` empty takes the how-to away. The how-to takes the focus while it is up, so the
     * scroll keys move it and not the hidden content, and gives it back to `back` when it goes.
     */
    NB.guideOver = (block, html, back) => {
        let over = $(':scope > .guide-over', block)
        if (!html) {
            if (!over) return
            const held = over === document.activeElement
            over.remove()
            if (held) back.focus()
            return
        }
        if (!over) {
            over = Object.assign(document.createElement('div'), { className: 'guide-over', tabIndex: -1 })
            block.append(over)
            if (block.contains(document.activeElement) && !document.activeElement.matches('input, textarea')) over.focus()
        }
        if (over.dataset.shown !== html) { over.innerHTML = html; over.dataset.shown = html }
    }
    /** The "?" beside a block title; lit while the how-to is open (F1 does the same inside `zone`). */
    NB.helpButton = (action, on, zone, arg = '') => `<button type="button" tabindex="-1" class="act help-btn" data-do="${action}" data-arg="${arg}" data-keep-focus ${on ? 'data-current' : ''}>${icon('help', '진행 순서 안내 보기')}<kbd data-zone-only="${zone}">F1</kbd></button>`

    // ---- 왼쪽 목록 블록 -------------------------------------------------------
    const menus = {}
    NB.on('menu-pick', arg => { const at = arg.indexOf(':'); menus[arg.slice(0, at)]?.(arg.slice(at + 1)) })
    /**
     * A left-hand list with one row chosen. ↑ ↓ choose at once (the block beside it follows). Esc goes back to `home`,
     * Enter goes on to `next` (the same block unless the work continues somewhere else).
     * `rows()` gives [{ id, label, sub, meta, group }]; a new `group` value starts a heading. `head()` adds buttons to the title row.
     */
    NB.menuBlock = (el, { name, page, title, home, next = home, homeLabel, backLabel = homeLabel, rows, current, choose, topics = [], head, keys = [] }) => {
        const store = NB.store
        el.classList.add('pg-left')
        NB.zone({ name, title, letter: 'A', page, el: () => el, focus() { list.focus(); store.touch(name) }, leave: NB.floating(el, home) })
        el.innerHTML = `<div class="zone-head"><b>${title}</b>${NB.zoneKey(name)}<span class="head-acts" data-head></span>${NB.floatClose(home)}</div><div class="menu" tabindex="-1"></div>`
        const list = $('.menu', el)
        const draw = () => {
            if (store.session.page !== page) return
            const now = current()
            const focused = document.activeElement === list
            if (head) $('[data-head]', el).innerHTML = head()
            let group
            list.innerHTML = rows().map(row => `${row.group !== undefined && row.group !== group ? `<h4>${esc(group = row.group)}</h4>` : ''}
                <div class="menu-row" data-do="menu-pick" data-arg="${name}:${esc(row.id)}" ${row.id === now ? 'data-current' : ''} ${focused && row.id === now ? 'data-cursor' : ''}>${row.mark ?? ''}<b>${esc(row.label)}</b><small>${esc(row.sub ?? '')}</small>${row.meta === undefined || row.meta === '' ? '' : `<span class="meta">${esc(row.meta)}</span>`}</div>`).join('')
            $('[data-current]', list)?.scrollIntoView({ block: 'nearest' })
        }
        const step = direction => {
            const all = rows()
            const next = all[NB.clamp(all.findIndex(row => row.id === current()) + direction, 0, all.length - 1)]
            if (next && next.id !== current()) choose(next.id)
        }
        menus[name] = id => { choose(id); store.touch(name) }
        NB.bind(name, [
            { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '고르기', run: (event, key) => step(key === 'ArrowDown' ? 1 : -1) },
            // Enter와 Esc가 같은 블록으로 가면 한 줄로, 다르면(도구 → 옵션 / 작업대) 따로 안내한다.
            ...(next === home ? [{ on: ['Enter', 'Escape'], caps: ['Enter', 'Esc'], label: homeLabel, run: () => { NB.go(home) } }]
                : [{ on: 'Enter', label: homeLabel, run: () => { NB.go(next) } }, { on: 'Escape', caps: ['Esc'], label: backLabel, run: () => { NB.go(home) } }]),
            ...keys,
        ])
        store.watch([...topics, name, 'zone', 'page'], draw)
    }

    // ---- 커서와 여러 개 고르기 --------------------------------------------------
    /** A cursor over a list of ids plus a set picked with Space. `ids()` is what an action applies to: the picked ones, or else the cursor. */
    NB.picker = () => {
        let cursor = ''
        const picked = new Set()
        return {
            get cursor() { return cursor },
            set cursor(id) { cursor = id },
            picked,
            /** Keeps the cursor and the picks inside `all`. */
            fit(all) {
                if (!all.includes(cursor)) cursor = all[0] ?? ''
                for (const id of [...picked]) if (!all.includes(id)) picked.delete(id)
            },
            move(all, by) { cursor = all[NB.clamp(all.indexOf(cursor) + by, 0, all.length - 1)] ?? '' },
            toggle(id = cursor) { if (!id) return; if (picked.has(id)) picked.delete(id); else picked.add(id) },
            all(all) { if (all.every(id => picked.has(id))) picked.clear(); else all.forEach(id => picked.add(id)) },
            ids: () => picked.size ? [...picked] : cursor ? [cursor] : [],
        }
    }

    // ---- 양식: 값 입력 칸 묶음 --------------------------------------------------
    // 칸은 data-f="키"로 값과 이어진다. 글 칸, 숫자 칸(↑ ↓ 와 − ＋), 선택 칸(탭 한 칸, ← →), 폴더 칸을 같은 모양과 키로 쓴다.
    const forms = new WeakMap()
    const formOf = node => forms.get(node.closest('[data-form]'))
    const nudgeButtons = `<span class="nudge"><button type="button" tabindex="-1" data-do="f-nudge" data-arg="-1" data-keep-focus>${icon('minus', '줄이기')}</button><button type="button" tabindex="-1" data-do="f-nudge" data-arg="1" data-keep-focus>${icon('plus', '늘리기')}</button></span>`
    NB.fields = {
        text: (key, label, { placeholder = '', secret = false } = {}) => `<div class="field"><span>${label}</span><input data-f="${key}" ${secret ? 'type="password" autocomplete="off"' : ''} placeholder="${esc(placeholder)}" spellcheck="false" aria-label="${esc(label)}"></div>`,
        area: (key, label, { rows = 3, placeholder = '', primary = false } = {}) => `<div class="field"><span>${label}</span><textarea data-f="${key}" ${primary ? 'data-primary' : ''} rows="${rows}" placeholder="${esc(placeholder)}" spellcheck="false" aria-label="${esc(label)}"></textarea></div>`,
        number: (key, label, { min = 0, max = 100, inc = 1, unit = '' } = {}) => `<div class="field"><span>${label}</span><div class="f-row"><input class="f-num" data-f="${key}" data-num data-min="${min}" data-max="${max}" data-inc="${inc}" inputmode="decimal" spellcheck="false" aria-label="${esc(label)}">${unit ? `<i>${unit}</i>` : ''}${nudgeButtons}</div></div>`,
        /** `options` is [[value, text]]; values are strings. */
        choice: (key, label, options) => `<div class="field"><span>${label}</span><div class="f-row"><div class="switch" tabindex="0" data-f="${key}" data-choice aria-label="${esc(label)}">${options.map(([value, text]) =>
            `<button type="button" tabindex="-1" data-do="f-choice" data-arg="${esc(value)}" data-keep-focus>${text}</button>`).join('')}</div></div></div>`,
        folder: (key, label) => `<div class="field"><span>${label}</span><button type="button" tabindex="0" data-f="${key}" data-folder data-do="f-folder"></button></div>`,
    }
    /**
     * Wires the fields inside `root` to one source of values: `read(key)` gives a value, `write(key, value, typing)` takes one
     * (`typing` true for keystrokes). `paint()` shows the values again and leaves the box being typed in alone.
     */
    NB.form = (root, { read, write }) => {
        root.setAttribute('data-form', '')
        const decimals = field => (field.dataset.inc.split('.')[1] ?? '').length
        const range = (field, value) => Number(NB.clamp(Number(value) || 0, Number(field.dataset.min), Number(field.dataset.max)).toFixed(decimals(field)))
        const show = field => {
            const value = read(field.dataset.f)
            if (field.hasAttribute('data-choice')) for (const button of $$('button', field)) button.toggleAttribute('data-current', button.dataset.arg === String(value))
            else if (field.hasAttribute('data-folder')) { field.innerHTML = `${icon('folder')}${esc(String(value ?? '').replaceAll('/', '\\') || '폴더 고르기')}`; field.title = String(value ?? '').replaceAll('/', '\\'); field.toggleAttribute('data-empty', !value) }
            else {
                if (field !== document.activeElement) field.value = field.hasAttribute('data-num') ? Number(value ?? 0).toFixed(decimals(field)) : value ?? ''
                NB.fitText(field)
            }
        }
        const form = {
            read, write,
            /** Everything Tab stops at, in order. */
            fields: () => $$('[data-f], [data-tab], [data-tabstop]', root).filter(field => field.offsetParent !== null && !field.disabled),
            paint() { $$('[data-f]', root).forEach(show) },
            nudge(field, direction) {
                const value = range(field, (Number(field.value) || 0) + direction * Number(field.dataset.inc))
                field.value = value.toFixed(decimals(field))
                write(field.dataset.f, value, false)
                if (field === document.activeElement) field.select()
            },
            turn(group, direction) {
                const buttons = $$('button', group)
                const now = buttons.findIndex(button => button.hasAttribute('data-current'))
                write(group.dataset.f, buttons[(now + direction + buttons.length) % buttons.length].dataset.arg, false)
                form.paint()
            },
        }
        forms.set(root, form)
        // 안내 줄의 '선택'·'값 조절'은 그 키가 통하는 칸에 있을 때만 보인다.
        root.addEventListener('focusin', () => NB.store.touch('legend'))
        root.addEventListener('input', event => {
            const field = event.target
            // 숫자 칸은 적는 중에도 허용 범위 안의 값만 넘긴다(칸의 글자는 포커스가 빠질 때 고쳐 적는다).
            if (field.dataset?.f) write(field.dataset.f, field.hasAttribute('data-num') ? range(field, field.value) : field.value, true)
        })
        // 숫자 칸은 포커스가 빠질 때 허용 범위와 자릿수로 고쳐 다시 적는다.
        root.addEventListener('focusout', event => {
            const field = event.target
            if (!field.dataset?.f || !field.hasAttribute('data-num')) return
            write(field.dataset.f, range(field, field.value), false)
            queueMicrotask(() => { if (field.isConnected) show(field) })
        })
        return form
    }
    NB.on('f-choice', (value, button) => { const form = formOf(button); form.write(button.closest('[data-choice]').dataset.f, value, false); form.paint() })
    NB.on('f-nudge', (direction, button) => formOf(button).nudge($('input', button.closest('.f-row')), +direction))
    NB.on('f-folder', async (arg, button) => {
        const form = formOf(button)
        const picked = await NB.backend.pickFolder(String(form.read(button.dataset.f) ?? ''), '폴더 선택')
        if (picked === null) return
        const path = picked.trim().replace(/\\/g, '/').replace(/\/+$/, '')
        if (!/^[A-Za-z]:(\/|$)/.test(path)) { NB.toast('드라이브 문자부터 입력해 주세요 (예: E:\\그림)'); return }
        form.write(button.dataset.f, path, false)
        form.paint()
    })
    /**
     * The keys every block of fields shares. `back` is the block Esc returns to. `enter(field, move)` may take Enter in a text box
     * (by default it moves to the next field, which is `move(1)`); returning false passes the key on.
     */
    NB.formKeys = (zone, form, { back, backLabel, enter, enterLabel = '' }) => {
        const active = selector => document.activeElement?.matches?.(selector) ? document.activeElement : null
        const move = direction => {
            const list = form.fields()
            list[(list.indexOf(document.activeElement) + direction + list.length) % list.length]?.focus()
        }
        NB.bind(zone, [
            { on: ['Tab', 'Shift+Tab'], caps: ['Tab', 'Shift+Tab'], label: '다음·이전 칸', run: (event, key) => move(key === 'Tab' ? 1 : -1) },
            { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '선택', when: () => Boolean(active('[data-choice]')), run: (event, key) => { const group = active('[data-choice]'); if (!group) return false; form.turn(group, key === 'ArrowRight' ? 1 : -1) } },
            { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '값 조절', when: () => Boolean(active('[data-num]')), run: (event, key) => { const field = active('[data-num]'); if (!field) return false; form.nudge(field, key === 'ArrowUp' ? 1 : -1) } },
            { on: ['Enter', 'Space'], run: () => { const group = active('[data-choice]'); if (!group) return false; form.turn(group, 1) } },
            { on: 'Enter', caps: ['Enter'], label: enterLabel, run: () => { const field = active('input, textarea, [data-order]'); if (!field) return false; return enter ? enter(field, move) : move(1) } },
            { on: 'Escape', caps: ['Esc'], label: backLabel, run: () => { if (typeof back === 'function') back(); else NB.go(back) } },
        ])
    }

    // 바닥에 붙은 버튼 줄(.side-foot)은 스크롤 내용을 가린다. 키보드로 옮긴 칸이 그 밑에 들어가면 줄 위로 올린다.
    // 부품.js의 focusin(칸 펼치기)보다 뒤에 등록돼 펼쳐진 크기로 잰다. 포인터로 누른 버튼은 건드리지 않는다
    // (누르는 사이 버튼이 밀리면 누름이 버려진다). 칸의 머리가 위로 넘어가지 않을 만큼만 올린다.
    document.addEventListener('focusin', event => {
        const field = event.target
        const side = field.closest?.('.pg-side')
        const foot = side && $(':scope > .side-foot', side)
        if (!foot || field === side || foot.contains(field) || !field.matches(':focus-visible')) return
        const box = field.getBoundingClientRect()
        const over = Math.min(box.bottom - foot.getBoundingClientRect().top + 40, box.top - side.getBoundingClientRect().top - 40)
        if (over > 0) side.scrollTop += over
    })

    /** Asks before something that cannot be undone: Enter does it, Esc leaves it. */
    NB.confirm = (title, note, label, run) => {
        const done = () => { NB.closeOverlay(); run() }
        const el = NB.openOverlay(`<div class="panel"><p class="panel-title">${esc(title)}</p><p class="panel-note">${esc(note)}</p>
            <p class="panel-foot"><span></span><button type="button" class="act" data-no>취소<kbd>Esc</kbd></button><button type="button" class="act" data-edit-save>${esc(label)}<kbd>Enter</kbd></button></p></div>`,
        // 취소 버튼에 포커스를 두고 누른 Enter는 취소다.
        event => { if (event.key !== 'Enter') return; event.preventDefault(); if (event.target.closest?.('[data-no]')) NB.closeOverlay(); else done(); return true })
        el.addEventListener('click', event => { if (event.target.closest('[data-edit-save]')) done(); else if (event.target.closest('[data-no]')) NB.closeOverlay() })
        el.focus()
    }
})(window.NB)
