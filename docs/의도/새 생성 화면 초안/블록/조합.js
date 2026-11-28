// 조합 블록: 프리셋 | 씬 | 캐릭터 3열을 연결선으로 시각화한다. 각 행 왼쪽의 단축키 문자를 입력하면 즉시 선택·연결된다.
// 씬 열은 갤러리에 표시 중인 씬 목록과 동일하다. 이 블록을 빼도 편집 블록은 독립적으로 동작한다(프리셋 연결 영역 클릭 이동만 제외).
// 마우스: 행 클릭으로 선택·연결, 호버 시 나타나는 연필 아이콘으로 수정, 씬 행 Ctrl+클릭으로 대기열 추가·제외.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const KINDS = ['preset', 'scene', 'character']

    NB.blocks.board = {
        mount(el) {
            const store = NB.store
            const cursor = { col: 1, index: [0, 0, 0] }
            NB.zone({
                name: 'board', title: '조합', letter: 'X', page: '*', el: () => el,
                focus() {
                    store.openSheet('board')
                    store.flush()
                    cursor.col = 1
                    cursor.index[1] = Math.max(0, lists()[1].findIndex(entry => entry.id === store.db.sceneId))
                    el.focus()
                    redraw()
                },
                // 높이가 낮은 창에서는 조합이 편집을 대체해 표시된다. 이때 Alt+X를 다시 누르면 편집으로 돌아간다.
                leave: () => $('[data-block="editor"]')?.offsetParent === null ? NB.go('editor') : false,
            })
            const lists = () => [store.presetList(), store.sceneList().map(item => item.scene), store.db.characters]
            // 커서는 이 블록 내부 상태이므로 자체 토픽(`board`)으로 알림을 모아 한 번에 렌더링한다.
            const redraw = () => store.touch('board')
            let linesQueued = false
            const queueLines = () => {
                if (linesQueued) return
                linesQueued = true
                requestAnimationFrame(() => { linesQueued = false; drawLines() })
            }

            const drawLines = () => {
                const svg = $('.board-lines', el)
                if (!svg || el.offsetParent === null) return
                const frame = el.getBoundingClientRect()
                svg.setAttribute('viewBox', `0 0 ${frame.width} ${frame.height}`)
                const point = (item, side) => {
                    const rect = item.getBoundingClientRect()
                    return [side === 'left' ? rect.left - frame.left : rect.right - frame.left, rect.top - frame.top + rect.height / 2]
                }
                const item = (kind, id) => $(`.board-item[data-kind="${kind}"][data-id="${id}"]`, el)
                const curve = (from, to, on) => {
                    const bend = (to[0] - from[0]) / 2
                    return `<path ${on ? 'data-on' : ''} d="M${from[0]} ${from[1]} C${from[0] + bend} ${from[1]} ${to[0] - bend} ${to[1]} ${to[0]} ${to[1]}"/>`
                }
                const paths = []
                for (const entry of lists()[1]) {
                    const node = item('scene', entry.id)
                    if (!node) continue
                    const on = entry.id === store.db.sceneId
                    for (const id of entry.presetIds) { const other = item('preset', id); if (other) paths.push([on, curve(point(other, 'right'), point(node, 'left'), on)]) }
                    for (const id of entry.characterIds) { const other = item('character', id); if (other) paths.push([on, curve(point(node, 'right'), point(other, 'left'), on)]) }
                }
                // 현재 선택된 씬의 연결선을 최상단에 그린다.
                svg.innerHTML = paths.sort((a, b) => a[0] - b[0]).map(pair => pair[1]).join('')
            }
            const draw = () => {
                if (!store.session.sheet.open) return
                const all = lists()
                const [presets, scenes, characters] = all
                const entry = store.scene()
                cursor.index = cursor.index.map((value, col) => NB.clamp(value, 0, Math.max(0, all[col].length - 1)))
                const focused = el.contains(document.activeElement)
                const row = (kind, item, index, badge, state, text) => {
                    const col = KINDS.indexOf(kind)
                    return `<div class="board-item" data-do="board-item" data-arg="${col}:${index}" data-kind="${kind}" data-id="${item.id}" ${state} ${focused && cursor.col === col && cursor.index[col] === index ? 'data-cursor' : ''}><kbd>${badge}</kbd><b>${esc(item.name)}</b><span>${esc(cut(text, 34))}</span>
                        <button type="button" tabindex="-1" class="icon-btn item-edit" data-do="board-edit" data-arg="${col}:${index}" data-keep-focus>${icon('pencil', '수정')}</button></div>`
                }
                let folder = null
                const presetRows = presets.map((preset, index) =>
                    `${preset.folder !== folder ? `<p class="board-folder">${icon('folder')}${esc(folder = preset.folder)}</p>` : ''}${row('preset', preset, index, index < 26 ? String.fromCharCode(97 + index) : '', entry.presetIds.includes(preset.id) ? 'data-linked' : '', preset.prompt)}`).join('')
                const sceneRows = scenes.map((item, index) =>
                    row('scene', item, index, index < 9 ? index + 1 : '', `${item.id === entry.id ? 'data-current' : ''} ${store.queuedItem(item.id) ? 'data-marked' : ''}`, item.prompt)).join('')
                const characterRows = characters.map((character, index) =>
                    row('character', character, index, index < 26 ? String.fromCharCode(65 + index) : '', entry.characterIds.includes(character.id) ? 'data-linked' : '', character.prompt)).join('')
                const scroll = $$('.board-col', el).map(col => col.scrollTop)
                const waiting = store.waiting().length
                el.innerHTML = `
                    <div class="zone-head"><b>조합</b>${NB.zoneKey('board')}</div>
                    <div class="board-cols">
                        <div class="board-col"><h3>프리셋</h3>${presetRows}</div>
                        <div class="board-col"><h3>씬 <em>${waiting ? `대기열 ${waiting}` : ''}</em></h3>${sceneRows}</div>
                        <div class="board-col"><h3>캐릭터</h3>${characterRows}</div>
                    </div>
                    <svg class="board-lines" preserveAspectRatio="none"></svg>`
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
                { on: 'Escape', caps: ['Esc'], label: '닫기', run: () => NB.closeSheet() },
            ])
            new ResizeObserver(queueLines).observe(el)
            el.addEventListener('scroll', queueLines, true)
            store.watch(['data', 'select', 'queue', 'sheet', 'zone', 'board'], draw)
        },
    }
})(window.NB)
