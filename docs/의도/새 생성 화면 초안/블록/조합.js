// 조합 블록: 평소에는 시트 위쪽의 한 줄 요약(`조합 · 프리셋 N · 캐릭터 M`)이고, 포커스를 받으면(Alt+X 또는 클릭) 편집 칸을 밀어내지 않고
// 그 위에 겹쳐 프리셋 | 씬 | 캐릭터 3열 보드를 펼친다. 포커스가 떠나면 다시 한 줄이 된다. 각 행 왼쪽의 단축키 문자를 입력하면 즉시 선택·연결된다.
// 씬 열은 갤러리에 표시 중인 씬 목록과 동일하다. 연결된 프리셋에는 조립 순서의 순번이 붙는다(순서는 편집 1단계의 조립 순서 목록에서 바꾼다).
// 이 블록을 빼도 편집 블록은 독립적으로 동작한다. 마우스: 행 클릭으로 선택·연결, 호버 시 나타나는 연필 아이콘으로 수정, 씬 행 Ctrl+클릭으로 대기열 추가·제외.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const KINDS = ['preset', 'scene', 'character']

    NB.blocks.board = {
        mount(el) {
            const store = NB.store
            const cursor = { col: 1, index: [0, 0, 0] }
            const sheet = el.closest('[data-block="sheet"]')
            // 캐릭터 편집이 시트 자리에 떠 있는 동안(생산 팝업에서 연 것) 그 안에서 누른 Alt+X는 씬 보드로 바꾸지 않는다.
            const characterBusy = () => store.session.sheet.open && store.session.sheet.kind === 'character'
                && (sheet?.contains(document.activeElement) || NB.currentZone() === 'production')
            const toScene = () => { cursor.col = 1; cursor.index[1] = Math.max(0, lists()[1].findIndex(entry => entry.id === store.db.sceneId)) }
            NB.zone({
                name: 'board', title: '조합', letter: 'X', page: '*', el: () => el,
                focus() {
                    if (characterBusy()) return
                    store.openSheet('board')
                    store.flush()
                    toScene()
                    el.focus()
                    redraw()
                },
                // 펼친 보드는 편집 위에 겹쳐 뜬 것이므로 Alt+X를 다시 누르면 접고 편집으로 돌아간다.
                leave: () => NB.go('editor'),
            })
            // 클릭으로 들어온 경우에도(포커스만 옮겨짐) 커서를 지금 씬에 둔다.
            el.addEventListener('focus', () => { if (NB.currentZone() !== 'board') toScene() })
            const lists = () => [store.presetList(), store.sceneList().map(item => item.scene), store.db.characters]
            const open = () => NB.currentZone() === 'board'
            // 커서는 이 블록 내부 상태이므로 자체 토픽(`board`)으로 알림을 모아 한 번에 렌더링한다.
            const redraw = () => store.touch('board')
            let linesQueued = false
            const queueLines = () => {
                if (linesQueued) return
                linesQueued = true
                requestAnimationFrame(() => { linesQueued = false; drawLines() })
            }

            const drawLines = () => {
                const panel = $('.board-full', el)
                const svg = panel && $('.board-lines', panel)
                if (!svg || panel.offsetParent === null) return
                const frame = panel.getBoundingClientRect()
                svg.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`)
                const point = (item, side) => {
                    const rect = item.getBoundingClientRect()
                    return [side === 'left' ? rect.left - frame.left : rect.right - frame.left, rect.top - frame.top + rect.height / 2]
                }
                const item = (kind, id) => $(`.board-item[data-kind="${kind}"][data-id="${id}"]`, panel)
                const curve = (from, to, on) => {
                    const bend = (to[0] - from[0]) / 2
                    return `<path ${on ? 'data-on' : ''} d="M${from[0]} ${from[1]} C${from[0] + bend} ${from[1]} ${to[0] - bend} ${to[1]} ${to[0]} ${to[1]}"/>`
                }
                const paths = []
                for (const entry of lists()[1]) {
                    const node = item('scene', entry.id)
                    if (!node) continue
                    const on = entry.id === store.db.sceneId
                    for (const preset of store.presetsOf(entry)) { const other = item('preset', preset.id); if (other) paths.push([on, curve(point(other, 'right'), point(node, 'left'), on)]) }
                    for (const id of entry.characterIds) { const other = item('character', id); if (other) paths.push([on, curve(point(node, 'right'), point(other, 'left'), on)]) }
                }
                // 현재 선택된 씬의 연결선을 최상단에 그린다.
                svg.innerHTML = paths.sort((a, b) => a[0] - b[0]).map(pair => pair[1]).join('')
            }
            const line = entry => `<div class="board-line"><b>조합</b><span>프리셋 ${store.presetsOf(entry).length} · 캐릭터 ${store.charactersOf(entry).length}</span>${NB.zoneKey('board', false)}</div>`
            const full = entry => {
                const all = lists()
                const [presets, scenes, characters] = all
                cursor.index = cursor.index.map((value, col) => NB.clamp(value, 0, Math.max(0, all[col].length - 1)))
                const row = (kind, item, index, badge, state, text, mark = '') => {
                    const col = KINDS.indexOf(kind)
                    return `<div class="board-item" data-do="board-item" data-arg="${col}:${index}" data-kind="${kind}" data-id="${item.id}" ${state} ${cursor.col === col && cursor.index[col] === index ? 'data-cursor' : ''}><kbd>${badge}</kbd><b>${esc(item.name)}</b><span>${esc(cut(text, 34))}</span>${mark}
                        <button type="button" tabindex="-1" class="icon-btn item-edit" data-do="board-edit" data-arg="${col}:${index}" data-keep-focus>${icon('pencil', '수정')}</button></div>`
                }
                let folder = null
                const presetRows = presets.map((preset, index) => {
                    // 연결된 프리셋에는 조립 순서(씬 프롬프트 줄 포함)의 순번을 붙인다.
                    const at = entry.order.indexOf(preset.id)
                    return `${preset.folder !== folder ? `<p class="board-folder">${icon('folder')}${esc(folder = preset.folder)}</p>` : ''}${row('preset', preset, index, index < 26 ? String.fromCharCode(97 + index) : '', at >= 0 ? 'data-linked' : '', preset.prompt, at >= 0 ? `<em class="board-order" title="조립 순서 ${at + 1}번째">${at + 1}</em>` : '')}`
                }).join('')
                const sceneRows = scenes.map((item, index) =>
                    row('scene', item, index, index < 9 ? index + 1 : '', `${item.id === entry.id ? 'data-current' : ''} ${store.queuedItem(item.id) ? 'data-marked' : ''}`, item.prompt)).join('')
                const characterRows = characters.map((character, index) =>
                    row('character', character, index, index < 26 ? String.fromCharCode(65 + index) : '', entry.characterIds.includes(character.id) ? 'data-linked' : '', character.prompt)).join('')
                const waiting = store.waiting().length
                return `<div class="board-full">
                    <div class="zone-head"><b>조합</b>${NB.zoneKey('board', false)}<span class="board-note">순서는 편집 1단계의 조립 순서에서 바꿔요</span></div>
                    <div class="board-cols">
                        <div class="board-col"><h3>프리셋</h3>${presetRows}</div>
                        <div class="board-col"><h3>씬 <em>${waiting ? `대기열 ${waiting}` : ''}</em></h3>${sceneRows}</div>
                        <div class="board-col"><h3>캐릭터</h3>${characterRows}</div>
                    </div>
                    <svg class="board-lines" preserveAspectRatio="none"></svg></div>`
            }
            const draw = () => {
                const { open: shown, kind } = store.session.sheet
                if (!shown || kind !== 'scene') return
                const entry = store.scene()
                const expanded = open()
                const scroll = $$('.board-col', el).map(col => col.scrollTop)
                el.toggleAttribute('data-open', expanded)
                el.innerHTML = (expanded ? full(entry) : '') + line(entry)
                if (!expanded) return
                $$('.board-col', el).forEach((col, index) => { col.scrollTop = scroll[index] ?? 0 })
                $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest' })
                drawLines()
            }
            const act = (col, index) => {
                const item = lists()[col][index]
                if (!item) return
                cursor.col = col
                cursor.index[col] = index
                if (col === 1) store.selectScene(item.id); else store.toggleLink(KINDS[col], item.id)
                redraw()
            }
            const moveCol = direction => {
                const col = cursor.col + direction
                if (col > 2) return NB.go('editor')
                cursor.col = Math.max(0, col)
                redraw()
            }
            const moveRow = direction => {
                const list = lists()[cursor.col]
                cursor.index[cursor.col] = NB.clamp(cursor.index[cursor.col] + direction, 0, Math.max(0, list.length - 1))
                if (cursor.col === 1 && list.length) store.selectScene(list[cursor.index[1]].id)
                redraw()
            }
            const pick = () => {
                const item = lists()[cursor.col][cursor.index[cursor.col]]
                if (!item) return
                if (cursor.col === 1) store.toggleQueue(item.id); else store.toggleLink(KINDS[cursor.col], item.id)
            }

            NB.on('board-item', (arg, row, event) => {
                const [col, index] = arg.split(':').map(Number)
                el.focus()
                if (col === 1 && (event.ctrlKey || event.metaKey)) { const item = lists()[1][index]; if (item) store.toggleQueue(item.id) } else act(col, index)
            })
            NB.on('board-edit', arg => {
                const [col, index] = arg.split(':').map(Number)
                const item = lists()[col][index]
                if (item) NB.editItem(KINDS[col], item)
            })
            NB.bind('board', [
                // 행 좌측 단축키로 즉시 선택·연결: 숫자는 씬, 소문자는 프리셋, 대문자(Shift+문자)는 캐릭터.
                { on: /^[1-9]$/, caps: ['1', 'a', 'A'], label: '단축키로 선택·연결', run: (event, key) => act(1, +key - 1) },
                { on: /^[A-Z]$/, run: (event, key) => act(0, key.charCodeAt(0) - 65) },
                { on: /^Shift\+[A-Z]$/, run: (event, key) => act(2, key.charCodeAt(6) - 65) },
                // 시트 내부는 위에서 아래로 이어지는 단일 포커스 흐름이다: 마지막 열에서 Tab이나 Enter를 누르면 편집으로 이동한다.
                { on: 'Tab', caps: ['Tab', 'Shift+Tab'], label: '다음·이전 열', run: () => moveCol(1) },
                { on: 'Shift+Tab', run: () => moveCol(-1) },
                { on: ['ArrowLeft', 'ArrowRight'], run: (event, key) => { cursor.col = NB.clamp(cursor.col + (key === 'ArrowRight' ? 1 : -1), 0, 2); redraw() } },
                { on: ['ArrowUp', 'ArrowDown'], run: (event, key) => moveRow(key === 'ArrowDown' ? 1 : -1) },
                { on: 'Space', label: '대기열 추가·연결 전환', run: pick },
                { on: ['Enter', 'Alt+ArrowDown'], caps: ['Enter'], label: '편집으로 이동', run: () => NB.go('editor') },
                { on: 'F2', label: '수정', run: () => { const item = lists()[cursor.col][cursor.index[cursor.col]]; if (item) NB.editItem(KINDS[cursor.col], item) } },
                // 펼친 보드는 편집 위에 겹친 것이라 Esc는 시트를 닫지 않고 접어서 편집으로 돌아간다(시트는 편집에서 Esc로 닫는다).
                { on: 'Escape', caps: ['Esc'], label: '접기', run: () => NB.go('editor') },
            ])
            new ResizeObserver(queueLines).observe(el)
            el.addEventListener('scroll', queueLines, true)
            store.watch(['data', 'select', 'queue', 'sheet', 'zone', 'board'], draw)
        },
    }
})(window.NB)
