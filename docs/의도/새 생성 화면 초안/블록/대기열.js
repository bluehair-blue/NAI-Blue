// 대기열 줄: 올린 순서대로 씬이 놓이고, 지금 도는 것이 강조된다. 대기열에 무언가 있을 때만 보인다.
// 씬은 올리는 순간의 값으로 고정된다(상태.js의 addQueue). 여기서는 순서와 장수만 고친다.
// 포인터로는 항목을 눌러 고르면 그 항목에 순서(‹ ›), 장수(− ＋), 빼기(×) 버튼이 나온다.
;(NB => {
    const { $, esc, icon } = NB
    const tool = (action, index, direction, glyph, label) =>
        `<button type="button" tabindex="-1" class="icon-btn" data-do="${action}" data-arg="${index}:${direction}" data-keep-focus>${icon(glyph, label)}</button>`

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
                    store.touch('tray')
                },
            })
            const draw = () => {
                const list = queue.items
                const focused = document.activeElement === el
                // 다 돌아 비워진 대기열에 포커스가 남아 있으면 갤러리로 돌려준다.
                if (!list.length && focused) NB.go('gallery')
                cursor = NB.clamp(cursor, 0, Math.max(0, list.length - 1))
                el.toggleAttribute('data-open', list.length > 0)
                el.innerHTML = !list.length ? '' : `<span class="zone-head"><b>대기열</b>${NB.zoneKey('tray')}</span><div class="tray-items no-bar" data-wheel-x>${list.map((item, index) => {
                    const on = focused && index === cursor
                    const count = item.state === 'wait' && !item.done ? `×${item.count}` : `${item.done}/${item.count}`
                    // 누르는 순간 줄이 포커스를 받으면 고른 항목에 버튼이 끼어들어 항목들이 밀리고, 떼는 자리가 다른 항목이 된다. 포커스는 고른 뒤에 준다.
                    return `<div class="tray-item" data-do="tray-pick" data-arg="${index}" data-keep-focus data-state="${item.state}" ${on ? 'data-cursor' : ''}>
                        ${on ? tool('tray-move', index, -1, 'left', '앞으로') : ''}<i>${index + 1}</i><b>${esc(item.name)}</b>
                        ${on ? tool('tray-count', index, -1, 'minus', '한 장 줄이기') : ''}<span>${count}</span>
                        ${on ? tool('tray-count', index, 1, 'plus', '한 장 늘리기') + tool('tray-move', index, 1, 'chevron', '뒤로') + tool('tray-remove', index, 0, 'close', '대기열에서 빼기') : ''}</div>`
                }).join('<span class="tray-arrow">→</span>')}</div><span class="tray-total">${store.queueDone()}/${store.queueTotal()}장</span>`
                $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            const pair = arg => arg.split(':').map(Number)
            NB.on('tray-pick', index => { cursor = +index; el.focus(); store.touch('tray') })
            NB.on('tray-move', arg => { const [index, direction] = pair(arg); cursor = store.moveQueue(index, direction); store.touch('tray') })
            NB.on('tray-count', arg => { const [index, direction] = pair(arg); store.countQueue(index, direction) })
            NB.on('tray-remove', arg => store.removeQueue(pair(arg)[0]))
            NB.bind('tray', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '항목', run: (event, key) => { cursor += key === 'ArrowRight' ? 1 : -1; store.touch('tray') } },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '장수', run: (event, key) => store.countQueue(cursor, key === 'ArrowUp' ? 1 : -1) },
                { on: ['Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift+← →'], label: '순서', run: (event, key) => { cursor = store.moveQueue(cursor, key.endsWith('Right') ? 1 : -1) } },
                { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '빼기', run: () => store.removeQueue(cursor) },
                { on: 'Enter', run: () => store.startQueue() },
                { on: 'Escape', caps: ['Esc'], label: '나가기', run: () => NB.go('gallery') },
            ])
            store.watch(['queue', 'results', 'zone', 'tray'], draw)
        },
    }
})(window.NB)
