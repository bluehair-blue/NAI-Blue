// 하단 대기열 바: 미완료 작업을 실행 순서대로 표시하고 현재 실행 중인 항목을 강조한다. 미완료 작업이 있을 때만 표시된다.
// 이미지 화면의 축약 대기열 뷰이며, 작업이 많으면 앞 12건만 보여주고 나머지는 생산 화면으로 연결한다.
// 마우스: 항목을 클릭해 선택하면 순서(‹ ›), 장수(− ＋), 제거(×) 버튼이 표시된다.
;(NB => {
    const { $, esc, icon } = NB
    const LIMIT = 12
    const tool = (action, id, direction, glyph, label) =>
        `<button type="button" tabindex="-1" class="icon-btn" data-do="${action}" data-arg="${id}:${direction}" data-keep-focus>${icon(glyph, label)}</button>`

    NB.blocks.tray = {
        mount(el) {
            const store = NB.store
            const shown = () => store.unfinished().slice(0, LIMIT)
            let cursor = ''     // 선택한 작업 ID
            const index = () => Math.max(0, shown().findIndex(item => item.id === cursor))
            NB.zone({
                name: 'tray', title: '대기열', letter: 'V', el: () => el,
                focus() {
                    if (!store.unfinished().length) { NB.toast('대기열이 비어 있어요 · Space로 씬을 추가하세요'); return }
                    el.focus()
                    store.touch('tray')
                },
            })
            const draw = () => {
                const all = store.unfinished()
                const list = all.slice(0, LIMIT)
                const focused = document.activeElement === el
                // 모든 작업이 끝나 대기열이 비워지면 포커스를 갤러리로 복귀시킨다.
                if (!list.length && focused) NB.go('gallery')
                cursor = list[index()]?.id ?? ''
                const stats = store.queueStats()
                el.toggleAttribute('data-open', list.length > 0)
                el.innerHTML = !list.length ? '' : `<span class="zone-head"><b>대기열</b>${NB.zoneKey('tray')}</span><div class="tray-items no-bar" data-wheel-x>${list.map((item, order) => {
                    const on = focused && item.id === cursor
                    const count = item.state === 'error' ? `오류 ${item.done}/${item.count}` : item.state === 'wait' && !item.done ? `×${item.count}` : `${item.done}/${item.count}`
                    // mousedown 시점에 포커스를 먼저 주면 조작 버튼이 삽입되며 항목이 밀려 mouseup 대상이 어긋나므로, 선택 완료 후 포커스를 부여한다.
                    return `<div class="tray-item" data-do="tray-pick" data-arg="${item.id}" data-keep-focus data-state="${item.state}" ${item.error ? `title="${esc(item.error)}"` : ''} ${on ? 'data-cursor' : ''}>
                        ${on ? tool('tray-move', item.id, -1, 'left', '앞으로 이동') : ''}<i>${order + 1}</i><b>${esc(store.jobName(item))}</b>
                        ${on ? tool('tray-count', item.id, -1, 'minus', '1장 줄이기') : ''}<span>${count}</span>
                        ${on ? tool('tray-count', item.id, 1, 'plus', '1장 늘리기') + tool('tray-move', item.id, 1, 'chevron', '뒤로 이동') + tool('tray-remove', item.id, 0, 'close', '대기열에서 제거') : ''}</div>`
                }).join('<span class="tray-arrow">→</span>')}
                    ${all.length > LIMIT ? `<button type="button" tabindex="-1" class="act" data-do="page" data-arg="production">외 ${NB.count(all.length - LIMIT)}건 · 생산 화면에서 보기</button>` : ''}</div>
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
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '항목 이동', run: (event, key) => step(key === 'ArrowRight' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '장수 조절', run: (event, key) => store.countJob(cursor, key === 'ArrowUp' ? 1 : -1) },
                { on: ['Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift+← →'], label: '순서 변경', run: (event, key) => { store.moveJob(cursor, key.endsWith('Right') ? 1 : -1) } },
                { on: ['Delete', 'Backspace'], caps: ['Delete'], label: '제거', run: () => { store.dropJobs([cursor]) } },
                { on: 'Enter', run: () => store.startQueue() },
                { on: 'Escape', caps: ['Esc'], label: '갤러리로', run: () => NB.go('gallery') },
            ])
            store.watch(['queue', 'results', 'zone', 'tray'], draw)
        },
    }
})(window.NB)
