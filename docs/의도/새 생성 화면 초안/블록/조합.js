// 조합 블록: 프리셋 | 씬 | 캐릭터를 세 열로 놓고 이은 것을 선으로 보인다. 배지 글자를 치면 바로 잇는다.
// 씬 열은 갤러리에 보이는 씬과 같다. 이 블록을 빼도 편집 블록은 그대로 돈다(프리셋 줄을 눌러 여기로 오는 길만 없어진다).
// 포인터: 줄을 누르면 고르거나 잇고, 줄에 올리면 나오는 연필로 고친다. 씬 줄의 Ctrl+누르기는 대기열에 올리기·내리기다.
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
                // 낮은 창에서는 조합이 편집을 대신해 뜬다. 그때 Alt+X를 또 누르면 편집으로 돌아간다. 둘 다 보이는 창에서는 닫을 것이 없다.
                leave: () => $('[data-block="editor"]')?.offsetParent === null ? NB.go('editor') : false,
            })
            const lists = () => [store.presetList(), store.sceneList().map(item => item.scene), store.db.characters]
            // 커서는 이 블록만의 상태다. 바뀌면 자기 주제를 알려, 같은 순간의 다른 변경과 한 번에 그려지게 한다.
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
                // 지금 씬의 선을 맨 위에 그린다.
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
                        <button type="button" tabindex="-1" class="icon-btn item-edit" data-do="board-edit" data-arg="${col}:${index}" data-keep-focus>${icon('pencil', '고치기')}</button></div>`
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
                // 배지 글자를 치면 바로 잇는다: 숫자는 씬, 소문자는 프리셋, 대문자는 캐릭터.
                { on: /^[1-9]$/, caps: ['1', 'a', 'A'], label: '배지 글자로 고르기·잇기', run: (event, key) => act(1, +key - 1) },
                { on: /^[A-Z]$/, run: (event, key) => act(0, key.charCodeAt(0) - 65) },
                { on: /^Shift\+[A-Z]$/, run: (event, key) => act(2, key.charCodeAt(6) - 65) },
                // 시트 안은 위에서 아래로 한 줄기다: 마지막 열을 지나거나 Enter를 누르면 편집으로 내려간다.
                { on: 'Tab', caps: ['Tab', 'Shift+Tab'], label: '다음·이전 열', run: () => moveCol(1) },
                { on: 'Shift+Tab', run: () => moveCol(-1) },
                { on: ['ArrowLeft', 'ArrowRight'], run: (event, key) => { cursor.col = NB.clamp(cursor.col + (key === 'ArrowRight' ? 1 : -1), 0, 2); redraw() } },
                { on: ['ArrowUp', 'ArrowDown'], run: (event, key) => moveRow(key === 'ArrowDown' ? 1 : -1) },
                { on: 'Space', label: '씬을 대기열에 올리기', run: pick },
                { on: ['Enter', 'Alt+ArrowDown'], caps: ['Enter'], label: '편집으로', run: () => NB.go('editor') },
                { on: 'F2', label: '고치기', run: () => { const item = lists()[cursor.col][cursor.index[cursor.col]]; if (item) NB.editItem(KINDS[cursor.col], item) } },
                { on: 'Escape', caps: ['Esc'], label: '닫기', run: () => NB.closeSheet() },
            ])
            new ResizeObserver(queueLines).observe(el)
            el.addEventListener('scroll', queueLines, true)
            store.watch(['data', 'select', 'queue', 'sheet', 'zone', 'board'], draw)
        },
    }
})(window.NB)
