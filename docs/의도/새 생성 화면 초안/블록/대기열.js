// 대기열 줄: 아직 끝나지 않은 작업이 도는 순서대로 놓이고, 지금 도는 것이 강조된다. 남은 작업이 있을 때만 보인다.
// 이미지 화면에서 대기열을 작게 보는 자리다. 작업이 많으면 앞의 몇 개만 보이고 나머지는 생산 화면에서 본다.
// 포인터로는 항목을 눌러 고르면 그 항목에 순서(‹ ›), 장수(− ＋), 빼기(×) 버튼이 나온다.
;(NB => {
    const { $, esc, icon } = NB
    const LIMIT = 12
    const tool = (action, id, direction, glyph, label) =>
        `<button type="button" tabindex="-1" class="icon-btn" data-do="${action}" data-arg="${id}:${direction}" data-keep-focus>${icon(glyph, label)}</button>`

    NB.blocks.tray = {
        mount(el) {
            const store = NB.store
            const shown = () => store.unfinished().slice(0, LIMIT)
            let cursor = ''     // 고른 작업의 id
            const index = () => Math.max(0, shown().findIndex(item => item.id === cursor))
            NB.zone({
                name: 'tray', title: '대기열', letter: 'V', el: () => el,
                focus() {
                    if (!store.unfinished().length) { NB.toast('대기열이 비어 있어요 · Space로 올리기'); return }
                    el.focus()
                    store.touch('tray')
                },
            })
            const draw = () => {
                const all = store.unfinished()
                const list = all.slice(0, LIMIT)
                const focused = document.activeElement === el
                // 다 돌아 비워진 대기열에 포커스가 남아 있으면 갤러리로 돌려준다.
                if (!list.length && focused) NB.go('gallery')
                cursor = list[index()]?.id ?? ''
                const stats = store.queueStats()
                el.toggleAttribute('data-open', list.length > 0)
                el.innerHTML = !list.length ? '' : `<span class="zone-head"><b>대기열</b>${NB.zoneKey('tray')}</span><div class="tray-items no-bar" data-wheel-x>${list.map((item, order) => {
                    const on = focused && item.id === cursor
                    const count = item.state === 'error' ? `오류 ${item.done}/${item.count}` : item.state === 'wait' && !item.done ? `×${item.count}` : `${item.done}/${item.count}`
                    // 누르는 순간 줄이 포커스를 받으면 고른 항목에 버튼이 끼어들어 항목들이 밀리고, 떼는 자리가 다른 항목이 된다. 포커스는 고른 뒤에 준다.
                    return `<div class="tray-item" data-do="tray-pick" data-arg="${item.id}" data-keep-focus data-state="${item.state}" ${item.error ? `title="${esc(item.error)}"` : ''} ${on ? 'data-cursor' : ''}>
                        ${on ? tool('tray-move', item.id, -1, 'left', '앞으로') : ''}<i>${order + 1}</i><b>${esc(store.jobName(item))}</b>
                        ${on ? tool('tray-count', item.id, -1, 'minus', '한 장 줄이기') : ''}<span>${count}</span>
                        ${on ? tool('tray-count', item.id, 1, 'plus', '한 장 늘리기') + tool('tray-move', item.id, 1, 'chevron', '뒤로') + tool('tray-remove', item.id, 0, 'close', '대기열에서 빼기') : ''}</div>`
                }).join('<span class="tray-arrow">→</span>')}
                    ${all.length > LIMIT ? `<button type="button" tabindex="-1" class="act" data-do="page" data-arg="production">외 ${NB.count(all.length - LIMIT)}작업 · 생산에서 보기</button>` : ''}</div>
                    <span class="tray-total">${NB.count(stats.done)}/${NB.count(stats.total)}장</span>`
                $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            const pair = arg => { const [id, direction] = arg.split(':'); return [id, +direction] }
            const step = direction => { const list = shown(); cursor = list[NB.clamp(index() + direction, 0, list.length - 1)]?.id ?? ''; store.touch('tray') }
            NB.on('tray-pick', id => { cursor = id; el.focus(); store.touch('tray') })
            NB.on('tray-move', arg => { const [id, direction] = pair(arg); cursor = id; store.moveJob(id, direction) })
            NB.on('tray-count', arg => { const [id, direction] = pair(arg); store.countJob(id, direction) })
            NB.on('tray-remove', arg => store.dropJobs([pair(arg)[0]]))
            NB.bind('tray', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '항목', run: (event, key) => step(key === 'ArrowRight' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '장수', run: (event, key) => store.countJob(cursor, key === 'ArrowUp' ? 1 : -1) },
                { on: ['Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift+← →'], label: '순서', run: (event, key) => { store.moveJob(cursor, key.endsWith('Right') ? 1 : -1) } },
                { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '빼기', run: () => { store.dropJobs([cursor]) } },
                { on: 'Enter', run: () => store.startQueue() },
                { on: 'Escape', caps: ['Esc'], label: '나가기', run: () => NB.go('gallery') },
            ])
            store.watch(['queue', 'results', 'zone', 'tray'], draw)
        },
    }
})(window.NB)
