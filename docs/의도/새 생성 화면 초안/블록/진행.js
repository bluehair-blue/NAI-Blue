// 진행 블록: 전체 진행률, 현재 생성 중인 작업, 예상 남은 시간, 최근 생성 이미지 스트립, 시작·일시정지·오류 재시도·완료 비우기.
// 생산 화면에서 하단 대기열 바(블록/대기열.js)의 확장 역할을 맡으며, 이미지 간 대기 카운트다운은 숫자 노드만 주기적으로 갱신한다.
;(NB => {
    const { $, esc, icon } = NB
    const RECENT = 40

    NB.blocks.monitor = {
        mount(el) {
            const store = NB.store
            const queue = store.session.queue
            let cursor = ''     // 선택한 결과 ID
            // 표에서 제거하거나 비운 작업의 이미지는 결과 뷰어에서 열 수 없으므로 스트립에서도 제외한다.
            const recent = () => {
                const ids = new Set(queue.items.map(job => job.id))
                return store.session.results.filter(result => ids.has(result.jobId)).slice(0, RECENT)
            }
            NB.zone({ name: 'monitor', title: '진행', letter: 'V', page: 'production', el: () => el, focus() { el.focus(); store.touch('monitor') } })

            const status = stats => {
                const job = queue.items.find(item => item.state === 'run')
                if (queue.running && queue.nextAt) return `다음 생성 대기 · <b data-countdown></b>`
                if (queue.running && job) return `생성 중 · <b>${esc(store.jobName(job))}</b> ${job.done + 1}/${NB.count(job.count)}`
                if (stats.left) return stats.done ? '일시정지 · 이어서 시작할 수 있어요' : '시작 전'
                return stats.jobs ? '완료' : '작업이 없어요'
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
                        ${stats.errors ? `<button type="button" tabindex="-1" class="act mon-error" data-do="jobs-filter" data-arg="error" data-keep-focus>오류 ${NB.count(stats.errors)}건 보기</button>
                            <button type="button" tabindex="-1" class="act" data-do="monitor-retry" data-keep-focus>${icon('retry')}오류 전체 재시도<kbd data-zone-only="jobs">Shift+R</kbd></button>` : ''}
                        ${stats.finished ? `<button type="button" tabindex="-1" class="act" data-do="monitor-clear" data-keep-focus>완료 ${NB.count(stats.finished)}건 비우기</button>` : ''}
                        ${queue.running ? `<button type="button" tabindex="-1" class="act mon-go" data-do="queue-go" data-keep-focus>${icon('stop')}일시정지<kbd>Ctrl+.</kbd></button>`
                            : `<button type="button" tabindex="-1" class="act mon-go" data-do="queue-go" data-keep-focus ${stats.left ? '' : 'disabled'}>${icon('play')}${stats.done && stats.left ? '이어서 시작' : '시작'}<kbd>Ctrl+Enter</kbd></button>`}
                    </span></div>
                    <div class="mon-strip no-bar" data-wheel-x>${shots.length ? shots.map(result =>
                        `<button type="button" tabindex="-1" class="mon-shot" data-do="shot-view" data-arg="${result.id}" data-keep-focus title="${esc(result.label)}" ${result.bad ? 'data-bad' : ''} ${focused && result.id === cursor ? 'data-cursor' : ''}><img src="${result.image}" alt=""></button>`).join('')
                        : '<span class="none">생성된 이미지가 여기에 표시돼요</span>'}</div>`
                countdown()
                $('[data-cursor]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            setInterval(() => { if (queue.nextAt) countdown() }, 500)

            const view = id => { if (id) NB.resultWindow({ resultId: id }) }
            NB.on('shot-view', view)
            NB.on('monitor-retry', () => { const count = store.retryJobs(); if (count) NB.toast(`오류 작업 ${NB.count(count)}건을 다시 대기열에 넣었어요`) })
            NB.on('monitor-clear', () => {
                const cleared = store.clearDone()
                if (cleared.length) NB.toast(`완료된 작업 ${NB.count(cleared.length)}건을 목록에서 비웠어요 · 생성된 이미지는 유지돼요`, () => store.restoreJobs(cleared))
            })
            NB.bind('monitor', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '최근 이미지 이동', run: (event, key) => {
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
