// 조립 순서 목록: 씬 편집(블록/편집.js)과 캐릭터 편집(블록/자료.js)이 함께 쓰는 부품. 저장소의 orderRows · moveOrder · linkPreset · unlinkPreset · isLinked에 의존한다.
// 씬이면 맨 위에 글로벌 베이스(고정)가, 그 아래에 연결한 프리셋과 자기 프롬프트 줄이 순서대로 놓인다. 캐릭터에는 글로벌 베이스 줄이 없다.
//
// 쓰는 법
//   const order = NB.orderList({ name: 'scene-order', kind: 'scene', id: () => store.db.sceneId, zone: 'editor', onEdit: row => … })
//     name   이 목록의 이름. 클릭 액션(data-do="이름:…")과 목록 자리(data-order="이름")가 이 이름을 쓰므로 화면에서 하나여야 한다
//     kind   'scene' | 'character'
//     id     씬·캐릭터 id, 또는 그것을 돌려주는 함수(고르는 대상이 바뀌는 편집 칸)
//     zone   키를 받을 블록 이름(NB.zone의 name). 키는 목록에 포커스가 있을 때만 통하고, 그때 안내 줄에도 보인다
//     onEdit(row) 고친다(F2, 고른 줄의 연필)를 눌렀을 때. row.kind는 'base' | 'preset' | 'self'. 없거나 false를 돌려주면
//            베이스는 고치기 창, 프리셋은 NB.editItem으로 열고, 자기 줄은 아무것도 하지 않는다(자기 프롬프트 칸으로 보내는 일은 쓰는 쪽이 한다)
//   order.html()      목록 HTML(제목 줄 + 줄들). 블록의 본문에 한 번 넣는다. 목록 자리는 Tab 순서에 드는 칸 하나다(data-tabstop, tabindex 0)
//   order.paint(root) root 안의 목록 자리를 지금 값으로 다시 적는다. 저장소가 바뀌어 블록이 다시 그릴 때 부른다(포커스는 그대로 남는다)
//   order.focus(root) 목록 자리에 포커스를 준다. order.cursor는 지금 고른 줄(씬의 -1은 글로벌 베이스)
//   키: ↑ ↓ 고르기 · Shift+↑ ↓ 옮기기 · Delete 연결 끊기 · / 프리셋 찾아 연결 · F2 고치기. Enter·Tab·Esc는 쓰는 블록의 키로 넘긴다
//   마우스: 줄을 누르면 고르고, 고른 줄에 위로·아래로·끊기·고치기 버튼이 뜬다. 제목 줄의 `프리셋 연결` 버튼이 찾기 메뉴를 연다
;(NB => {
    const { $, esc, cut, icon } = NB
    const isIn = (el, name) => Boolean(el?.closest?.(`[data-order="${name}"]`))

    NB.orderList = ({ name, kind, id, zone, onEdit }) => {
        const store = NB.store
        const ownerId = () => typeof id === 'function' ? id() : id
        const hasBase = kind === 'scene'
        // 고른 줄은 줄 번호와 함께 그 줄의 key(베이스는 'base')로 기억해, 다른 곳(조합 보드)에서 순서가 바뀌어도 같은 줄에 남는다.
        const state = { cursor: 0, key: '', owner: '' }
        const rows = () => store.orderRows(kind, ownerId())
        const first = () => hasBase ? -1 : 0
        const keyAt = (list, index) => index < 0 ? 'base' : list[index]?.key ?? ''
        /** Keeps the cursor on the row it was on; a new owner starts on its own prompt row. */
        const settle = () => {
            const list = rows()
            if (state.owner !== ownerId()) { state.owner = ownerId(); state.key = store.SELF }
            const onBase = state.key === 'base' && hasBase
            const found = onBase ? -1 : list.findIndex(row => row.key === state.key)
            state.cursor = NB.clamp(onBase || found >= 0 ? found : state.cursor, first(), list.length - 1)
            state.key = keyAt(list, state.cursor)
            return list
        }
        const setCursor = index => { const list = rows(); state.cursor = NB.clamp(index, first(), list.length - 1); state.key = keyAt(list, state.cursor) }
        const spot = root => $(`[data-order="${name}"]`, root ?? document)
        const focusList = () => spot()?.focus({ preventScroll: true })
        const act = (verb, arg = '') => `data-do="${name}:${verb}" data-arg="${arg}"`
        const button = (verb, arg, glyph, label, keys) =>
            `<button type="button" tabindex="-1" class="icon-btn" ${act(verb, arg)} title="${esc(label)} · ${keys}">${icon(glyph, label)}</button>`

        // 고른 줄에만 버튼을 띄운다. 자기 프롬프트 줄은 옮길 수 있고 끊을 수 없으며, 글로벌 베이스 줄은 고치기만 된다.
        const rowHtml = (row, index) => {
            const here = index === state.cursor
            const tools = !here ? '' : row.kind === 'base' ? button('edit', index, 'pencil', '고치기', 'F2')
                : button('up', index, 'up', '위로', 'Shift+↑') + button('down', index, 'down', '아래로', 'Shift+↓')
                    + (row.kind === 'preset' ? button('drop', index, 'close', '연결 끊기', 'Delete') : '') + button('edit', index, 'pencil', '고치기', 'F2')
            return `<div class="order-row" data-kind="${row.kind}" ${here ? 'data-current' : ''} ${act('pick', index)}>
                <i>${row.kind === 'base' ? '·' : index + 1}</i><b>${esc(row.folder ? `${row.folder}/${row.name}` : row.name)}</b><small>${esc(cut(row.prompt, 80)) || '비어 있음'}</small>
                <span class="order-tools">${tools}</span></div>`
        }
        const rowsHtml = () => {
            const list = settle()
            const base = hasBase ? rowHtml({ kind: 'base', name: '글로벌 베이스', folder: '', prompt: store.db.base }, -1) : ''
            return base + list.map(rowHtml).join('')
        }

        // ---- 동작 -------------------------------------------------------------
        const move = direction => {
            const to = store.moveOrder(kind, ownerId(), state.cursor, direction)
            if (to >= 0) setCursor(to)
            redraw()
        }
        const drop = () => {
            const row = rows()[state.cursor]
            if (row?.kind !== 'preset') { if (row) store.say('자기 프롬프트 줄은 끊을 수 없어요'); return }
            store.unlinkPreset(kind, ownerId(), row.presetId)
            redraw()
        }
        const edit = () => {
            const row = state.cursor < 0 ? { kind: 'base' } : rows()[state.cursor]
            if (!row || onEdit?.(row)) return
            if (row.kind === 'base') NB.editWindow({
                title: '글로벌 베이스', note: '모든 씬의 맨 앞에 붙어요',
                fields: [{ key: 'base', label: '글로벌 베이스', value: store.db.base, rows: 3 }],
                save: values => { store.write('base', values.base) },
            })
            else if (row.kind === 'preset') NB.editItem('preset', store.presetOf(row.presetId))
        }
        /** Opens the preset finder; the picked preset goes right below the chosen row. */
        const find = anchor => {
            const free = store.presetList().filter(preset => !store.isLinked(kind, ownerId(), preset.id))
            if (!free.length) { store.say('연결할 프리셋이 더 없어요'); return }
            NB.menu(free.map(preset => ({ label: `${preset.folder}/${preset.name}`, hint: cut(preset.prompt, 28), id: preset.id })), anchor ?? spot() ?? document.body, {
                search: true, placeholder: '연결할 프리셋 찾기', empty: '맞는 프리셋이 없어요',
                onClose: focusList,
                onPick: item => {
                    const at = store.linkPreset(kind, ownerId(), item.id, state.cursor)
                    if (at >= 0) setCursor(at)
                    redraw()
                },
            })
        }
        const pick = index => { setCursor(index); redraw() }
        // 저장소가 바뀌면 블록이 paint를 부르지만, 커서만 바뀐 것은 여기서 바로 다시 적는다.
        const redraw = () => { paint(); focusList() }

        NB.on(`${name}:pick`, index => { pick(+index); focusList() })
        NB.on(`${name}:up`, index => { setCursor(+index); move(-1) })
        NB.on(`${name}:down`, index => { setCursor(+index); move(1) })
        NB.on(`${name}:drop`, index => { setCursor(+index); drop() })
        NB.on(`${name}:edit`, index => { setCursor(+index); edit() })
        NB.on(`${name}:find`, (arg, el) => find(el))
        const inList = () => isIn(document.activeElement, name)
        NB.bind(zone, [
            // 안내 줄이 두 줄로 넘치지 않게 고르기와 옮기기를 한 항목으로 적는다.
            { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓', 'Shift+↑ ↓'], label: '고르기·옮기기', when: inList, run: (event, key) => pick(state.cursor + (key === 'ArrowDown' ? 1 : -1)) },
            { on: ['Shift+ArrowUp', 'Shift+ArrowDown'], when: inList, run: (event, key) => move(key.endsWith('Down') ? 1 : -1) },
            { on: 'Delete', label: '끊기', when: inList, run: drop },
            { on: '/', label: '프리셋 연결', when: inList, run: () => find() },
            { on: 'F2', label: '고치기', when: inList, run: edit },
        ])

        const html = () => `<div class="order-head"><span>조립 순서</span>
                <button type="button" tabindex="-1" class="act dashed" ${act('find')}>${icon('plus')}프리셋 연결<kbd data-order-key="${name}">/</kbd></button></div>
            <div class="order" data-order="${name}" data-tabstop tabindex="0" role="listbox" aria-label="조립 순서">${rowsHtml()}</div>`
        function paint(root) {
            const el = spot(root)
            if (el) el.innerHTML = rowsHtml()
        }
        return {
            html, paint,
            focus: root => spot(root)?.focus({ preventScroll: true }),
            get cursor() { return state.cursor },
        }
    }

    // 목록에 들어오고 나갈 때 안내 줄의 목록 키를 켜고 끈다(키는 when으로 목록에 포커스가 있을 때만 보인다).
    const touchLegend = event => { if (event.target.closest?.('[data-order]')) NB.store.touch('legend') }
    document.addEventListener('focusin', touchLegend)
    document.addEventListener('focusout', touchLegend)
})(window.NB ??= {})
