// 대기열 바: 모든 화면의 맨 아래(안내 줄 바로 위)에 늘 있는 한 줄. 비었을 때 · 고른 것 · 생산 중 · 멈춤 · 끝남을 같은 높이 안에서 바꿔 보인다.
// 대기열의 시작·일시정지 키(Ctrl+Enter, Ctrl+.)를 맡는다. 작업 하나하나의 순서와 장수는 생산 팝업(Alt+V)에서 고친다.
;(NB => {
    const { $, esc, icon } = NB
    const RECENT = 4

    NB.blocks.tray = {
        mount(el) {
            const store = NB.store
            const queue = store.session.queue
            // 바의 빈 곳이나 제목을 눌러도 생산 팝업이 열린다(안의 다른 버튼은 자기 data-do를 먼저 받는다).
            el.dataset.do = 'tray-production'
            el.dataset.keepFocus = ''
            const onImages = () => store.session.page === 'images'
            // 다른 화면에서 바를 누르면 이미지 화면으로 건너간다(내비의 화면 전환과 같은 순서).
            const toImages = () => { if (onImages()) return; store.closeSheet(); store.setPage('images'); store.flush() }
            const recent = () => store.recentShots(RECENT)
            const act = (action, text, key, extra = '') => `<button type="button" tabindex="-1" class="act ${extra}" data-do="${action}" data-keep-focus>${text}${key ? `<kbd>${key}</kbd>` : ''}</button>`
            // 생산 팝업은 이미지 화면의 블록이라 Alt+V도 그 화면에서만 통한다. 다른 화면에서는 키 표기를 두지 않는다.
            const setting = () => act('tray-production', '생산 세팅', onImages() ? 'Alt+V' : '', store.session.production.open ? 'tray-on' : '')
            const summary = html => `<button type="button" tabindex="-1" class="tray-sum" data-do="tray-production" data-keep-focus>${html}</button>`

            const running = stats => {
                const job = queue.items.find(item => item.state === 'run')
                const now = queue.stopping ? '<b>이 장까지 받고 멈춰요</b>'
                    : queue.nextAt ? `다음 장까지 <b data-countdown></b>`
                    : job ? `생성 중 · <b>${esc(store.jobName(job))}</b> ${NB.count(job.done + 1)}/${NB.count(job.count)}장째` : '생성 중'
                const part = stats.total ? stats.done / stats.total : 0
                return {
                    left: `${summary(`${now} · 전체 ${NB.count(stats.done)} / ${NB.count(stats.total)} · 남은 ${NB.span(stats.leftMs)}${stats.errors ? ` · <em>오류 ${NB.count(stats.errors)}</em>` : ''}`)}<span class="tray-bar"><i style="width:${(part * 100).toFixed(1)}%"></i></span>`,
                    center: act('tray-stop', `${icon('stop')}일시정지`, 'Ctrl+.', 'tray-go'),
                    right: setting(),
                }
            }
            const waiting = stats => {
                const scenes = stats.scenes ?? new Set(store.unfinished().map(job => job.sceneId)).size
                const characters = stats.characters ?? 0
                const paused = store.unfinished().some(job => job.done > 0)
                const errors = stats.errors ? ` · <em>오류 ${NB.count(stats.errors)}</em>` : ''
                // 기록에서 제외한 장만 남았으면 그것이 다시 생성 대기라는 것을 알린다.
                const redo = queue.recent.filter(result => result.bad && store.unfinished().some(job => job.id === result.jobId)).length
                const redoOnly = redo > 0 && redo === stats.left
                const text = redoOnly ? `완료 ${NB.count(stats.done)}장 · 제외 ${NB.count(redo)}장은 다시 생성 대기${errors}`
                    : paused ? `일시정지 · ${NB.count(stats.done)} / ${NB.count(stats.total)} · 남은 ${NB.count(stats.left)}장${errors}`
                    : `씬 ${NB.count(scenes)}개 · ${characters ? `캐릭터 ${NB.count(characters)}명 · ` : ''}${NB.count(stats.left)}장 · 예상 ${NB.count(stats.cost ?? 0)} Anlas${errors}`
                return {
                    left: summary(text),
                    center: act('tray-start', `${icon('play')}${paused && !redoOnly ? '이어서 시작' : '시작'}`, 'Ctrl+Enter', 'tray-go'),
                    right: setting(),
                }
            }
            const failed = stats => ({
                left: summary(`멈춤 · <em>오류 ${NB.count(stats.errors)}</em> · 남은 장은 다시 시도하면 이어서 만들어요`),
                center: act('tray-retry', `${icon('retry')}다시 시도`, '', 'tray-go'),
                right: setting(),
            })
            const finished = stats => {
                const shots = recent()
                return {
                    left: `${summary(`완료 ${NB.count(stats.done)}장`)}<span class="tray-shots">${shots.map(result => `<button type="button" tabindex="-1" data-do="tray-shot" data-arg="${result.id}" data-keep-focus title="${esc(result.label)} · 대기열 결과에서 보기"><img src="${result.image}" alt=""></button>`).join('')}</span>`,
                    center: shots.length ? act('tray-shot', '새 결과 보기') : '',
                    right: act('tray-clear', '비우기'),
                }
            }
            const empty = () => ({
                left: summary(`비어 있음 · ${onImages() ? '씬 선택 모드나 Space로 고르면 여기에 모여요' : '이미지 화면에서 씬을 고르면 여기에 모여요'}`),
                center: '',
                right: '',
            })

            const countdown = () => { const node = $('[data-countdown]', el); if (node) node.textContent = `${Math.max(0, Math.ceil((queue.nextAt - Date.now()) / 1000))}초` }
            const draw = () => {
                const stats = store.queueStats()
                const { left, center, right } = queue.running ? running(stats) : stats.left ? waiting(stats) : stats.errors ? failed(stats) : stats.finished ? finished(stats) : empty()
                el.innerHTML = `<div class="tray-left"><b class="tray-title">대기열</b>${left}</div><div class="tray-center">${center}</div><div class="tray-acts">${right}</div>`
                countdown()
            }
            setInterval(() => { if (queue.nextAt) countdown() }, 500)

            /** Opens a picture of this run in the history block's 'run' scope (no id: the newest). From another screen it comes to the images screen first. */
            const openShot = id => {
                const result = store.session.queue.recent.find(item => item.id === id) ?? recent()[0]
                if (!result) return
                toImages()
                store.setHistory({ scope: 'run', runId: result.id, view: 'one' })
                store.selectScene(result.state.sceneId)
                store.flush()
                NB.go('history')
            }
            NB.on('tray-production', () => { toImages(); NB.go('production', true) })
            NB.on('tray-start', () => store.startQueue())
            NB.on('tray-stop', () => store.stopQueue())
            NB.on('tray-retry', () => { if (store.retryJobs()) store.startQueue() })
            NB.on('tray-shot', openShot)
            NB.on('tray-clear', () => {
                const cleared = store.clearDone()
                if (cleared.length) NB.toast(`완료된 작업 ${NB.count(cleared.length)}건을 비웠어요 · 만든 이미지는 그대로예요`, () => store.restoreJobs(cleared))
            })
            NB.bind('*', [
                { on: 'Ctrl+Enter', run: () => store.startQueue() },
                { on: 'Ctrl+.', run: () => { if (!store.stopQueue()) NB.toast('실행 중인 대기열이 없어요') } },
            ])
            store.watch(['queue', 'results', 'page', 'production'], draw)
        },
    }
})(window.NB)
