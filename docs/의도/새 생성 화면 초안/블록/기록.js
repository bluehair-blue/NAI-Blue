// 기록 블록: 생성한 이미지를 확대(원본 크기 1:1 포함)하거나 전체 그리드로 보고, 기록의 설정을 편집기에 불러온다.
// 범위는 둘이다(store.session.history.scope): 'scene'은 지금 씬의 결과, 'run'은 이번 생산(store.session.queue.recent)의 결과를 씬과 캐릭터를 넘나들며 본다.
// 대기열에서 만든 장은 X로 제외하면 그만큼 다시 생성 대기에 들어간다(store.markShot). 이미지 메뉴는 바탕/이미지 메뉴.js가 정한다.
// 폴더 트리와 갤러리 영역 위에 표시되며 편집 시트는 가리지 않는다. 갤러리나 폴더 블록으로 이동하면 닫힌다.
;(NB => {
    const { $, $$, esc, cut, icon, clamp } = NB
    const DRAG = 4   // 이미지 위에서 이 거리(px) 미만으로 움직이고 떼면 드래그가 아니라 클릭으로 판정한다
    const STRIP = { width: 64, gap: 10 }

    NB.blocks.history = {
        mount(el) {
            const store = NB.store
            const state = store.session.history
            // scope: 'scene' | 'run'. runId는 'run' 범위에서 보는 결과의 id(없거나 사라졌으면 가장 최근 장).
            state.scope ??= 'scene'
            state.runId ??= ''
            let back = 'gallery'
            let shown = ''
            let canDrop = false
            NB.zone({
                name: 'history', title: '기록', letter: 'S', el: () => el,
                focus() {
                    if (!state.open) back = NB.currentZone()
                    // 대기 중인 토픽(직전 블록 전환 등)을 먼저 비워야 열자마자 닫힘 조건에 걸리지 않는다.
                    store.flush()
                    store.openHistory()
                    // 표시 상태로 전환된 뒤에야 포커스를 받을 수 있다.
                    store.flush()
                    el.focus()
                },
                // 기록 블록에 포커스가 있을 때 Alt+S를 다시 누르면 닫힌다.
                leave: () => close(),
            })
            const option = (action, key, text) => `<button type="button" tabindex="-1" data-do="${action}" data-arg="${key}" data-keep-focus>${text}</button>`
            el.innerHTML = `
                <div class="rec-head">
                    <div class="zone-head"><b>기록</b>${NB.zoneKey('history')}</div>
                    <div class="switch rec-scope">${option('history-scope', 'scene', '이 씬')}${option('history-scope', 'run', '대기열 결과')}${icon('swap')}<kbd data-zone-only="history">Q</kbd></div>
                    <div class="rec-scene">
                        <button type="button" tabindex="-1" class="icon-btn" data-do="history-scene" data-arg="-1" data-keep-focus>${icon('up', '이전 씬')}</button>
                        <b data-rec-name></b>
                        <button type="button" tabindex="-1" class="icon-btn" data-do="history-scene" data-arg="1" data-keep-focus>${icon('down', '다음 씬')}</button>
                    </div>
                    <span class="meta" data-rec-count></span>
                    <div class="switch rec-view">${option('history-view', 'one', '한 장')}${option('history-view', 'all', '전체')}${icon('swap')}<kbd data-zone-only="history">V</kbd></div>
                    <button type="button" tabindex="-1" class="act" data-do="history-close">닫기<kbd data-zone-only="history">Esc</kbd></button>
                </div>
                <div class="rec-stage" data-rec-stage></div>
                <div class="rec-info" data-rec-info></div>
                <div class="rec-list" data-rec-list data-wheel-x></div>
                <div class="rec-foot" data-rec-foot></div>`
            const stage = $('[data-rec-stage]', el)
            const info = $('[data-rec-info]', el)
            const list = $('[data-rec-list]', el)
            const foot = $('[data-rec-foot]', el)

            const run = () => state.scope === 'run'
            // 대기열에 아직 그 작업이 있는 장만 제외할 수 있다(비운 작업이나 지난 생산의 장은 다시 만들 곳이 없다).
            const droppable = result => Boolean(result?.jobId) && store.session.queue.items.some(job => job.id === result.jobId)
            const one = () => state.view === 'one'
            const shots = () => run() ? store.session.queue.recent : store.sceneResults()
            const at = () => {
                if (!run()) return store.session.shot
                const index = shots().findIndex(item => item.id === state.runId)
                return Math.max(0, index)
            }
            const current = () => shots()[at()]
            const findResult = id => store.session.results.find(item => item.id === id) ?? store.session.queue.recent.find(item => item.id === id)

            /** Which picture of its job this is ("3번째 장"), counted in the order they were made. */
            const nth = result => {
                const made = result.jobId ? store.shotsOf(result.jobId) : []
                const index = made.indexOf(result)
                return index < 0 ? '' : ` · ${index + 1}번째 장`
            }
            // ---- 썸네일 목록의 페이지: 한 장 보기는 한 줄 스트립, 전체 보기는 칸을 채우는 그리드 ----
            let page = { page: 1, pages: 1, size: 1 }
            const capacity = () => {
                const style = getComputedStyle(list)
                const width = list.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
                if (one()) return Math.max(1, Math.floor((width + STRIP.gap) / (STRIP.width + STRIP.gap)))
                const gap = parseFloat(style.rowGap) || 0
                const columns = Math.max(1, style.gridTemplateColumns.split(' ').length)
                const cell = (width - gap * (columns - 1)) / columns
                const height = list.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
                return columns * Math.max(1, Math.floor((height + gap) / (cell * 5 / 4 + gap)))
            }
            const drawList = (items, index, key) => {
                const size = capacity()
                const part = NB.paginate(items, Math.floor(index / size) + 1, size)
                page = { page: part.page, pages: part.pages, size }
                // 목록이 그대로면 썸네일을 다시 렌더링하지 않고 선택 표시만 이동한다(탐색 시 이미지 재로딩 방지).
                const signature = part.items.map(item => `${item.id}${store.matchesEditor(item, key) ? '=' : ''}${item.bad ? '!' : ''}`).join()
                if (list.dataset.signature !== signature) {
                    list.dataset.signature = signature
                    list.innerHTML = part.items.map(item =>
                        `<button type="button" tabindex="-1" class="shot" data-do="history-pick" data-dbl="result-load" data-arg="${item.id}" ${item.bad ? 'data-bad' : ''} data-keep-focus title="${esc(run() ? `${item.label} · ` : '')}seed ${item.seed} · 더블클릭해 편집기에 불러오기">
                            <img src="${item.image}" alt="" loading="lazy">${store.matchesEditor(item, key) ? '<em>현재 값</em>' : ''}${item.bad ? '<s>제외</s>' : ''}<i>${item.seed}</i></button>`).join('')
                        || `<p class="none">${run() ? '이번 생산에서 만든 이미지가 아직 없어요 · Ctrl+Enter로 시작' : '이 씬으로 생성한 이미지가 아직 없어요 · Ctrl+Enter로 생성'}</p>`
                }
                const id = items[index]?.id
                for (const button of $$('.shot', list)) button.toggleAttribute('data-current', button.dataset.arg === id)
                $('[data-current]', list)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                const had = foot.innerHTML !== ''
                foot.innerHTML = NB.pager({ page: part.page, pages: part.pages, action: 'history-page', prevKey: '[', nextKey: ']' })
                // 안내 줄의 '페이지' 항목은 페이지가 둘 이상일 때만 보인다.
                if (had !== (part.pages > 1)) store.touch('legend')
            }
            const drawInfo = (result, key) => {
                const made = result.state
                const zoom = state.actual ? 'actual' : 'fit'
                // 대기열에서 만든 장만 제외할 수 있다(제외하면 그 작업이 한 장 더 만든다).
                const drop = droppable(result) ? `<button type="button" tabindex="-1" class="act rec-drop" data-do="history-drop" data-keep-focus ${result.bad ? 'data-on' : ''}>${result.bad ? '제외 풀기' : '제외하고 다시 생성'}<kbd data-zone-only="history">X</kbd></button>` : ''
                info.innerHTML = `
                    <span class="meta" title="해상도 · Steps · Guidance · Sampler · Rescale">${String(made.size).split(' ')[0]} · ${made.steps} · ${Number(made.guidance).toFixed(1)} · ${esc(made.sampler)} · ${Number(made.rescale).toFixed(2)}</span>
                    <span class="meta" data-select>seed ${result.seed}</span>
                    <button type="button" tabindex="-1" class="act" data-do="history-seed" data-keep-focus>이 시드 적용<kbd data-zone-only="history">S</kbd></button>
                    ${drop}
                    <div class="switch rec-zoom">${['fit', 'actual'].map(key => `<button type="button" tabindex="-1" data-do="history-zoom" data-arg="${key}" data-keep-focus ${key === zoom ? 'data-current' : ''}>${key === 'fit' ? '맞춤' : '원본 크기'}</button>`).join('')}${icon('swap')}<kbd data-zone-only="history">Z</kbd></div>
                    ${store.matchesEditor(result, key) ? '<span class="chip rec-same">현재 편집 값</span>'
                        : `<button type="button" tabindex="-1" class="act rec-load" data-do="result-load" data-arg="${result.id}" data-keep-focus>이 설정으로 편집<kbd data-zone-only="history">Enter</kbd></button>`}
                    <p class="rec-prompt" data-select title="${esc(made.prompt)}">${esc(cut(made.prompt, 200))}</p>`
            }
            const undoLoad = NB.undoLoad
            const draw = topics => {
                // 갤러리나 폴더 트리는 이 블록에 가려지므로 그리로 이동하면 닫는다. 좁은 창에서 시트까지 덮는 경우 그쪽으로 이동해도 닫는다.
                const zone = NB.currentZone()
                if (state.open && topics.has('zone') && (zone === 'gallery' || zone === 'folders' || (['board', 'editor'].includes(zone) && getComputedStyle(el).position === 'fixed'))) { state.scope = 'scene'; store.closeHistory() }
                // 설정 불러오기 이후 편집이 발생하면 되돌리기를 무효화하고 토스트의 되돌리기 버튼도 닫는다(다른 블록의 되돌리기는 건드리지 않음).
                if (!store.session.undo && NB.toast.undo === undoLoad) NB.dropUndo()
                el.toggleAttribute('data-open', state.open)
                // 시트 헤더의 기록 버튼이 활성 상태로 표시되도록 body 속성을 동기화한다.
                document.body.toggleAttribute('data-history-open', state.open)
                if (!state.open) return
                const items = shots()
                const index = at()
                const result = items[index]
                el.dataset.view = state.view
                el.dataset.scope = run() ? 'run' : 'scene'
                $('[data-rec-name]', el).textContent = run() ? (result ? `${result.label}${nth(result)}` : '이번 생산') : store.scene().name
                $('[data-rec-count]', el).textContent = items.length ? `${NB.count(index + 1)} / ${NB.count(items.length)}` : '0장'
                for (const button of $$('[data-do="history-view"]', el)) button.toggleAttribute('data-current', button.dataset.arg === state.view)
                for (const button of $$('[data-do="history-scope"]', el)) button.toggleAttribute('data-current', button.dataset.arg === (run() ? 'run' : 'scene'))
                const key = store.editorKey()
                drawList(items, index, key)
                if (shown !== (result?.id ?? '')) {
                    shown = result?.id ?? ''
                    stage.innerHTML = result ? `<img src="${result.image}" alt="" draggable="false"><em class="rec-bad">제외함 · 다시 생성 대기</em>` : ''
                }
                stage.toggleAttribute('data-actual', state.actual)
                stage.toggleAttribute('data-bad', Boolean(result?.bad))
                if (result) drawInfo(result, key); else info.innerHTML = ''
                // 안내 줄의 '제외'는 대기열에서 만든 장을 볼 때만 보인다.
                if (canDrop !== droppable(result)) { canDrop = droppable(result); store.touch('legend') }
            }

            /** Shows the picture at `index` of the current scope. In the run scope its scene becomes the current one, so the sheet follows. */
            const showAt = index => {
                const items = shots()
                if (!items.length) return
                const target = items[clamp(index, 0, items.length - 1)]
                if (!run()) { store.showResult(clamp(index, 0, items.length - 1)); return }
                store.setHistory({ runId: target.id })
                store.selectScene(target.state.sceneId)
            }
            const stepShot = delta => showAt(at() + delta)
            const stepScene = delta => {
                if (run()) {
                    // 대기열 결과에서는 다른 조합(씬 × 캐릭터)이 시작되는 장으로 건너뛴다.
                    const items = shots()
                    const job = items[at()]?.jobId
                    let index = at()
                    while (items[index + delta] && items[index + delta].jobId === job) index += delta
                    if (items[index + delta]) showAt(index + delta)
                    return
                }
                const scenes = store.sceneList().map(item => item.scene)
                const next = scenes[scenes.findIndex(entry => entry.id === store.db.sceneId) + delta]
                if (next) store.selectScene(next.id)
            }
            const goPage = number => {
                const target = clamp(Math.round(number) || 1, 1, page.pages)
                if (target !== page.page) showAt((target - 1) * page.size)
            }
            /** Switches the scope, keeping the picture in view when it belongs to the other scope too. */
            const setScope = scope => {
                if ((run() ? 'run' : 'scene') === scope) return
                const result = current()
                if (scope === 'run') {
                    const inRun = result && store.session.queue.recent.includes(result)
                    store.setHistory({ scope, runId: inRun ? result.id : store.session.queue.recent[0]?.id ?? '' })
                    if (inRun || store.session.queue.recent[0]) store.selectScene((inRun ? result : store.session.queue.recent[0]).state.sceneId)
                } else {
                    store.setHistory({ scope })
                    if (result) { store.selectScene(result.state.sceneId); store.flush(); const index = store.sceneResults().indexOf(result); if (index >= 0) store.showResult(index) }
                }
                store.touch('legend')
            }
            // '전체' 그리드에서 상하 방향키 이동을 위해 한 행에 배치된 썸네일 열 수를 계산한다.
            const columns = () => {
                const items = $$('.shot', list)
                return Math.max(1, items.filter(item => item.offsetTop === items[0].offsetTop).length)
            }
            /** Switches between fit and original size, keeping the pressed point (or the middle, by key) where it was on screen. */
            const zoom = (actual, pointer) => {
                const image = $('img', stage)
                if (!image || state.view !== 'one') return false
                const frame = stage.getBoundingClientRect()
                const at = pointer ? { x: pointer.clientX, y: pointer.clientY } : { x: frame.left + frame.width / 2, y: frame.top + frame.height / 2 }
                const before = image.getBoundingClientRect()
                const part = { x: clamp((at.x - before.left) / before.width, 0, 1), y: clamp((at.y - before.top) / before.height, 0, 1) }
                store.setHistory({ actual })
                store.flush()
                if (!actual) return
                const after = image.getBoundingClientRect()
                stage.scrollLeft += after.left + after.width * part.x - at.x
                stage.scrollTop += after.top + after.height * part.y - at.y
            }
            const load = id => {
                // 클릭 도중 새 결과가 추가돼 인덱스가 밀려도 처음 클릭한 기록을 불러온다.
                const result = findResult(id)
                if (!result) return
                store.selectScene(result.state.sceneId)
                if (store.restoreResult(result)) NB.toast('기록의 설정을 편집기에 불러왔어요', undoLoad)
                store.flush()
                NB.go('editor')
            }
            const useSeed = () => {
                const result = current()
                if (!result) return
                store.useSeed(result.seed)
                NB.toast(`시드 ${result.seed} 적용 · 비우면 다시 무작위`)
            }
            const drop = () => {
                const result = current()
                if (!droppable(result)) return
                const bad = !result.bad
                store.markShot(result, bad)
                NB.toast(bad ? '제외했어요 · 그만큼 다시 생성 대기에 들어가요' : '제외를 풀었어요')
            }
            const menu = (at, byMenuKey = false) => { const result = current(); if (result) NB.imageMenu(result, at, { byMenuKey }) }
            // 닫으면 '이 씬'으로 돌아간다(다음에 Alt+S로 열 때 고른 씬의 기록이 보이게). 대기열 결과는 대기열 바나 Q로 다시 연다.
            const close = () => {
                state.scope = 'scene'
                store.closeHistory()
                NB.go(store.session.sheet.open && (back === 'board' || back === 'editor') ? back : 'gallery')
            }
            /** Opens a scene's history from its newest picture (the gallery's count badge and `새 결과`). */
            const openScene = id => {
                store.selectScene(id)
                store.showResult(0)
                store.setHistory({ scope: 'scene', view: 'one' })
                store.flush()
                NB.go('history')
            }

            // 큰 이미지: 클릭 시 맞춤 ↔ 원본 크기 전환, 원본 크기에서는 드래그로 패닝한다.
            stage.addEventListener('pointerdown', event => {
                if (event.button !== 0 || !event.isPrimary || 'panning' in stage.dataset || !event.target.closest('img')) return
                const start = { x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop }
                let dragged = false
                stage.setPointerCapture(event.pointerId)
                const move = pointer => {
                    const dx = pointer.clientX - start.x
                    const dy = pointer.clientY - start.y
                    if (!dragged && Math.hypot(dx, dy) < DRAG) return
                    dragged = true
                    stage.dataset.panning = ''
                    stage.scrollLeft = start.left - dx
                    stage.scrollTop = start.top - dy
                }
                const end = pointer => {
                    stage.removeEventListener('pointermove', move)
                    stage.removeEventListener('pointerup', end)
                    stage.removeEventListener('pointercancel', end)
                    delete stage.dataset.panning
                    if (!dragged && pointer.type === 'pointerup') zoom(!state.actual, pointer)
                }
                stage.addEventListener('pointermove', move)
                stage.addEventListener('pointerup', end)
                stage.addEventListener('pointercancel', end)
            })
            // 큰 이미지나 썸네일의 오른쪽 클릭: 썸네일이면 그 장을 먼저 고른다.
            el.addEventListener('contextmenu', event => {
                const thumb = event.target.closest('.shot')
                if (!thumb && !event.target.closest('.rec-stage img')) return
                event.preventDefault()
                if (thumb) { showAt(shots().findIndex(item => item.id === thumb.dataset.arg)); store.flush() }
                menu({ x: event.clientX, y: event.clientY })
            })

            // 시트 헤더의 썸네일: 이 씬 범위로 그 장을 크게 본다.
            NB.on('result-show', (id, thumb) => {
                const index = store.sceneResults().findIndex(item => item.id === id)
                if (index < 0) return
                // 시트 헤더에서 현재 크게 보고 있는 썸네일을 다시 클릭하면 기록 블록을 닫는다.
                if (state.open && !run() && one() && index === store.session.shot && !el.contains(thumb)) return close()
                store.setHistory({ scope: 'scene', view: 'one' })
                store.showResult(index)
                NB.go('history')
            })
            NB.on('history-pick', id => { const index = shots().findIndex(item => item.id === id); if (index >= 0) { showAt(index); store.setHistory({ view: 'one' }) } })
            NB.on('result-load', load)
            NB.on('history-open', openScene)
            NB.on('fresh-open', openScene)
            // 대기열 결과에서 한 장을 연다(대기열 바의 작은 그림, 생산 팝업). id가 없으면 가장 최근 장.
            NB.on('history-run', id => {
                const recent = store.session.queue.recent
                const result = recent.find(item => item.id === id) ?? recent[0]
                if (!result) return
                store.setHistory({ scope: 'run', runId: result.id, view: 'one' })
                store.selectScene(result.state.sceneId)
                store.flush()
                NB.go('history')
            })
            NB.on('history-close', close)
            NB.on('history-toggle', () => { if (state.open) close(); else NB.go('history') })
            NB.on('history-view', view => store.setHistory({ view, actual: false }))
            NB.on('history-scope', setScope)
            NB.on('history-zoom', mode => zoom(mode === 'actual'))
            NB.on('history-seed', useSeed)
            NB.on('history-drop', drop)
            NB.on('history-page', number => goPage(+number))
            NB.on('history-scene', delta => stepScene(+delta))
            NB.bind('history', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '이전·다음', run: (event, key) => stepShot(key === 'ArrowRight' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이전·다음 씬', when: one, run: (event, key) => stepScene(key === 'ArrowDown' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '위아래', when: () => !one(), run: (event, key) => stepShot((key === 'ArrowDown' ? 1 : -1) * columns()) },
                { on: ['PageUp', 'PageDown'], run: (event, key) => stepShot(key === 'PageDown' ? 1 : -1) },
                { on: ['[', ']'], caps: ['[ ]'], label: '페이지', when: () => page.pages > 1, run: (event, key) => goPage(page.page + (key === ']' ? 1 : -1)) },
                // '전체' 보기에서 Enter는 선택한 기록을 한 장 보기로 크게 연다. 설정 불러오기는 파라미터가 보이는 '한 장' 보기에서만 수행한다.
                { on: 'Enter', label: '크게 보기', when: () => !one(), run: () => store.setHistory({ view: 'one' }) },
                { on: 'Enter', when: one, run: () => load(current()?.id) },
                { on: 'X', caps: ['X'], label: '제외', when: () => droppable(current()), run: drop },
                { on: NB.imageMenuKeys, caps: ['M'], label: '메뉴', run: (event, key) => menu($('.shot[data-current]', list) ?? stage, key !== 'M') },
                { on: 'Q', run: () => setScope(run() ? 'scene' : 'run') },
                { on: 'V', run: () => store.setHistory({ view: one() ? 'all' : 'one', actual: false }) },
                { on: 'Z', run: () => zoom(!state.actual) },
                { on: 'S', when: one, run: useSeed },
                { on: 'Escape', run: close },
            ])
            store.watch(['history', 'shot', 'results', 'select', 'data', 'typing', 'zone', 'queue'], draw)
            // 창 크기나 시트 폭이 바뀌면 한 페이지에 드는 썸네일 수가 달라진다(목록 칸의 크기는 내용과 상관없이 정해진다).
            let resizing = 0
            new ResizeObserver(() => { cancelAnimationFrame(resizing); resizing = requestAnimationFrame(() => { if (state.open) draw(new Set()) }) }).observe(list)
        },
    }
})(window.NB)
