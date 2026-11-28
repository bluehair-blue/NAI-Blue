// 대기열 줄: 올린 순서대로 씬이 놓이고, 지금 도는 것이 강조된다. 대기열에 무언가 있을 때만 보인다.
// 씬은 올리는 순간의 값으로 고정된다(상태.js의 addQueue). 여기서는 순서와 장수만 고친다.
;(NB => {
    const { $, esc } = NB

    NB.blocks.tray = {
        mount(el) {
            const store = NB.store
            const queue = store.session.queue
            let cursor = 0
            NB.zone({
                name: 'tray', title: '대기열', letter: 'V', el: () => el,
                focus() {
                    if (!queue.items.length) { NB.toast('대기열이 비어 있어요 · Space로 올리기'); return }
                    el.focus()
                    draw()
                },
            })
            const draw = () => {
                const list = queue.items
                const focused = document.activeElement === el
                // 다 돌아 비워진 대기열에 포커스가 남아 있으면 갤러리로 돌려준다.
                if (!list.length && focused) NB.go('gallery')
                cursor = NB.clamp(cursor, 0, Math.max(0, list.length - 1))
                el.toggleAttribute('data-open', list.length > 0)
                el.innerHTML = !list.length ? '' : `<span class="tray-label">${NB.zoneKey('tray')}대기열</span><div class="tray-items no-bar">${list.map((item, index) =>
                    `<div class="tray-item" data-do="tray-pick" data-arg="${index}" data-state="${item.state}" ${focused && index === cursor ? 'data-cursor' : ''}><i>${index + 1}</i><b>${esc(item.name)}</b><span>${item.state === 'wait' && !item.done ? `×${item.count}` : `${item.done}/${item.count}`}</span></div>`,
                ).join('<span class="tray-arrow">→</span>')}</div><span class="tray-total">${store.queueDone()}/${store.queueTotal()}장</span>`
                $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            const shift = direction => store.editQueue(items => {
                const item = items[cursor]
                const other = items[cursor + direction]
                // 이미 돌았거나 도는 것은 제자리에 둔다.
                if (!item || !other || item.state !== 'wait' || other.state !== 'wait') return
                items[cursor] = other
                items[cursor + direction] = item
                cursor += direction
            })
            const count = direction => store.editQueue(items => {
                const item = items[cursor]
                if (item && item.state !== 'done') item.count = NB.clamp(item.count + direction, item.done + 1, 50)
            })
            const remove = () => store.editQueue(items => {
                if (items[cursor]?.state === 'run') NB.toast('지금 만드는 중이에요'); else items.splice(cursor, 1)
            })

            NB.on('tray-pick', index => { cursor = +index; el.focus(); draw() })
            NB.bind('tray', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '항목', run: (event, key) => { cursor += key === 'ArrowRight' ? 1 : -1; draw() } },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '장수', run: (event, key) => count(key === 'ArrowUp' ? 1 : -1) },
                { on: ['Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift+← →'], label: '순서', run: (event, key) => shift(key.endsWith('Right') ? 1 : -1) },
                { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '빼기', run: remove },
                { on: 'Enter', run: () => store.startQueue() },
                { on: 'Escape', caps: ['Esc'], label: '나가기', run: () => NB.go('gallery') },
            ])
            store.watch(['queue', 'results', 'zone'], draw)
        },
    }
})(window.NB)
