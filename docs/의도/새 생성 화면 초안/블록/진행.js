// 진행: 대기열 전체가 얼마나 만들어졌는지, 지금 무엇을 만드는지, 언제 끝날지, 방금 나온 이미지. 시작·멈춤, 오류 난 것 다시, 끝난 것 비우기.
// 생산 화면에서 대기열 줄(블록/대기열.js)이 하던 일을 넓게 맡는다. 쉬는 동안의 남은 초는 1초마다 숫자만 고친다.
;(NB => {
    const { $, esc, icon } = NB
    const RECENT = 40

    NB.blocks.monitor = {
        mount(el) {
            const store = NB.store
            const queue = store.session.queue
            let cursor = ''     // 고른 결과의 id
            // 표에서 빼거나 비운 작업의 이미지는 여기서도 빠진다(결과 창이 그 작업을 열 수 없다).
            const recent = () => {
                const ids = new Set(queue.items.map(job => job.id))
                return store.session.results.filter(result => ids.has(result.jobId)).slice(0, RECENT)
            }
            NB.zone({ name: 'monitor', title: '진행', letter: 'V', page: 'production', el: () => el, focus() { el.focus(); store.touch('monitor') } })

            const status = stats => {
                const job = queue.items.find(item => item.state === 'run')
                if (queue.running && queue.nextAt) return `쉬는 중 · 다음 장까지 <b data-countdown></b>`
                if (queue.running && job) return `만드는 중 · <b>${esc(store.jobName(job))}</b> ${job.done + 1}/${NB.count(job.count)}`
                if (stats.left) return stats.done ? '멈춤 · 이어서 시작할 수 있어요' : '시작 전'
                return stats.jobs ? '끝남' : '작업이 없어요'
            }
            const countdown = () => { const node = $('[data-countdown]', el); if (node) node.textContent = `${Math.max(0, Math.ceil((queue.nextAt - Date.now()) / 1000))}초` }
            const draw = () => {
                if (store.session.page !== 'production') return
                const stats = store.queueStats()
                const shots = recent()
                if (!shots.some(result => result.id === cursor)) cursor = shots[0]?.id ?? ''
                const focused = document.activeElement === el
                const part = stats.total ? stats.done / stats.total : 0
                el.innerHTML = `<div class="mon-top">
                    <span class="zone-head"><b>진행</b>${NB.zoneKey('monitor')}</span>
                    <b class="mon-count">${NB.count(stats.done)} / ${NB.count(stats.total)}장</b>
                    <span class="mon-bar"><i style="width:${(part * 100).toFixed(1)}%"></i></span>
                    <span class="mon-state">${status(stats)}</span>
                    ${stats.left ? `<span class="meta">남은 ${NB.count(stats.left)}장 · ${NB.span(stats.leftMs)}</span>` : ''}
                    <span class="mon-acts">
                        ${stats.errors ? `<button type="button" tabindex="-1" class="act mon-error" data-do="jobs-filter" data-arg="error" data-keep-focus>오류 ${NB.count(stats.errors)}작업 보기</button>
                            <button type="button" tabindex="-1" class="act" data-do="monitor-retry" data-keep-focus>${icon('retry')}오류 전부 다시<kbd data-zone-only="jobs">Shift+R</kbd></button>` : ''}
                        ${stats.finished ? `<button type="button" tabindex="-1" class="act" data-do="monitor-clear" data-keep-focus>끝난 ${NB.count(stats.finished)}작업 비우기</button>` : ''}
                        ${queue.running ? `<button type="button" tabindex="-1" class="act mon-go" data-do="queue-go" data-keep-focus>${icon('stop')}멈춤<kbd>Ctrl+.</kbd></button>`
                            : `<button type="button" tabindex="-1" class="act mon-go" data-do="queue-go" data-keep-focus ${stats.left ? '' : 'disabled'}>${icon('play')}${stats.done && stats.left ? '이어서 시작' : '시작'}<kbd>Ctrl+Enter</kbd></button>`}
                    </span></div>
                    <div class="mon-strip no-bar" data-wheel-x>${shots.length ? shots.map(result =>
                        `<button type="button" tabindex="-1" class="mon-shot" data-do="shot-view" data-arg="${result.id}" data-keep-focus title="${esc(result.label)}" ${result.bad ? 'data-bad' : ''} ${focused && result.id === cursor ? 'data-cursor' : ''}><img src="${result.image}" alt=""></button>`).join('')
                        : '<span class="none">방금 나온 이미지가 여기에 놓여요</span>'}</div>`
                countdown()
                $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            setInterval(() => { if (queue.nextAt) countdown() }, 500)

            const view = id => { if (id) NB.resultWindow({ resultId: id }) }
            NB.on('shot-view', view)
            NB.on('monitor-retry', () => { const count = store.retryJobs(); if (count) NB.toast(`오류 난 ${NB.count(count)}작업을 다시 대기에 넣었어요`) })
            NB.on('monitor-clear', () => {
                const cleared = store.clearDone()
                if (cleared.length) NB.toast(`끝난 ${NB.count(cleared.length)}작업을 표에서 비웠어요 · 이미지는 폴더에 있어요`, () => store.restoreJobs(cleared))
            })
            NB.bind('monitor', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '방금 나온 이미지', run: (event, key) => {
                    const shots = recent()
                    cursor = shots[NB.clamp(shots.findIndex(result => result.id === cursor) + (key === 'ArrowRight' ? 1 : -1), 0, shots.length - 1)]?.id ?? ''
                    store.touch('monitor')
                } },
                { on: 'Enter', label: '크게 보기', run: () => view(cursor) },
                { on: 'Escape', caps: ['Esc'], label: '작업 표로', run: () => { NB.go('jobs') } },
            ])
            store.watch(['queue', 'results', 'zone', 'monitor', 'page'], draw)
        },
    }
})(window.NB)
