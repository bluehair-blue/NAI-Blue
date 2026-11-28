// 기록 블록: 현재 씬으로 생성한 이미지를 확대(원본 크기 1:1 포함)하거나 전체 그리드로 보고, 기록의 설정을 편집기에 불러온다.
// 폴더 트리와 갤러리 영역 위에 표시되며 편집 시트는 가리지 않아 결과를 보면서 편집할 수 있다. 갤러리나 폴더 블록으로 이동하면 닫힌다.
// 이 블록을 제거하면 확대 보기와 설정 불러오기가 함께 빠지며, 시트 헤더 썸네일과 카드 장수 배지는 동작하지 않는다.
;(NB => {
    const { $, $$, esc, cut, icon, clamp } = NB
    const DRAG = 4   // 이미지 위에서 이 거리(px) 미만으로 움직이고 떼면 드래그가 아니라 클릭으로 판정한다

    NB.blocks.history = {
        mount(el) {
            const store = NB.store
            const state = store.session.history
            let back = 'gallery'
            let shown = ''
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
                <div class="rec-list" data-rec-list data-wheel-x></div>`
            const stage = $('[data-rec-stage]', el)
            const info = $('[data-rec-info]', el)
            const list = $('[data-rec-list]', el)

            const shots = () => store.sceneResults()
            const one = () => state.view === 'one'
            const drawList = (items, index, key) => {
                // 목록이 그대로면 썸네일을 다시 렌더링하지 않고 선택 표시만 이동한다(탐색 시 이미지 재로딩 방지).
                const signature = items.map(item => `${item.id}${store.matchesEditor(item, key) ? '=' : ''}`).join()
                if (list.dataset.signature !== signature) {
                    list.dataset.signature = signature
                    list.innerHTML = items.map(item =>
                        `<button type="button" tabindex="-1" class="shot" data-do="result-show" data-dbl="result-load" data-arg="${item.id}" data-keep-focus title="seed ${item.seed} · 더블클릭해 편집기에 불러오기">
                            <img src="${item.image}" alt="" loading="lazy">${store.matchesEditor(item, key) ? '<em>현재 값</em>' : ''}<i>${item.seed}</i></button>`).join('')
                        || '<p class="none">이 씬으로 생성한 이미지가 아직 없어요 · Ctrl+Enter로 생성</p>'
                }
                for (const button of $$('.shot', list)) button.toggleAttribute('data-current', button.dataset.arg === items[index]?.id)
                $('[data-current]', list)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            const drawInfo = (result, key) => {
                const made = result.state
                const zoom = state.actual ? 'actual' : 'fit'
                info.innerHTML = `
                    <span class="meta" title="해상도 · Steps · Guidance · Sampler · Rescale">${String(made.size).split(' ')[0]} · ${made.steps} · ${Number(made.guidance).toFixed(1)} · ${esc(made.sampler)} · ${Number(made.rescale).toFixed(2)}</span>
                    <span class="meta" data-select>seed ${result.seed}</span>
                    <button type="button" tabindex="-1" class="act" data-do="history-seed" data-keep-focus>이 시드 적용<kbd data-zone-only="history">S</kbd></button>
                    <div class="switch rec-zoom">${['fit', 'actual'].map(key => `<button type="button" tabindex="-1" data-do="history-zoom" data-arg="${key}" data-keep-focus ${key === zoom ? 'data-current' : ''}>${key === 'fit' ? '맞춤' : '원본 크기'}</button>`).join('')}${icon('swap')}<kbd data-zone-only="history">Z</kbd></div>
                    ${store.matchesEditor(result, key) ? '<span class="chip rec-same">현재 편집 값</span>'
                        : `<button type="button" tabindex="-1" class="act rec-load" data-do="result-load" data-arg="${result.id}" data-keep-focus>이 설정으로 편집<kbd data-zone-only="history">Enter</kbd></button>`}
                    <p class="rec-prompt" data-select title="${esc(made.prompt)}">${esc(cut(made.prompt, 200))}</p>`
            }
            const undoLoad = () => { if (store.undoRestore()) NB.toast('불러오기 전 상태로 되돌렸어요') }
            const draw = topics => {
                // 갤러리나 폴더 트리는 이 블록에 가려지므로 그리로 이동하면 닫는다. 좁은 창에서 시트·대기열까지 덮는 경우 그쪽으로 이동해도 닫는다.
                const zone = NB.currentZone()
                if (state.open && topics.has('zone') && (zone === 'gallery' || zone === 'folders' || (['board', 'editor', 'tray'].includes(zone) && getComputedStyle(el).position === 'fixed'))) store.closeHistory()
                // 설정 불러오기 이후 편집이 발생하면 되돌리기를 무효화하고 토스트의 되돌리기 버튼도 닫는다(다른 블록의 되돌리기는 건드리지 않음).
                if (!store.session.undo && NB.toast.undo === undoLoad) NB.dropUndo()
                el.toggleAttribute('data-open', state.open)
                // 시트 헤더의 기록 버튼이 활성 상태로 표시되도록 body 속성을 동기화한다.
                document.body.toggleAttribute('data-history-open', state.open)
                if (!state.open) return
                const items = shots()
                const index = store.session.shot
                const result = items[index]
                el.dataset.view = state.view
                $('[data-rec-name]', el).textContent = store.scene().name
                $('[data-rec-count]', el).textContent = items.length ? `${index + 1} / ${items.length}` : '0장'
                for (const button of $$('[data-do="history-view"]', el)) button.toggleAttribute('data-current', button.dataset.arg === state.view)
                const key = store.editorKey()
                drawList(items, index, key)
                if (shown !== (result?.id ?? '')) {
                    shown = result?.id ?? ''
                    stage.innerHTML = result ? `<img src="${result.image}" alt="" draggable="false">` : ''
                }
                stage.toggleAttribute('data-actual', state.actual)
                if (result) drawInfo(result, key); else info.innerHTML = ''
            }

            const stepShot = delta => store.showResult(store.session.shot + delta)
            const stepScene = delta => {
                const scenes = store.sceneList().map(item => item.scene)
                const next = scenes[scenes.findIndex(entry => entry.id === store.db.sceneId) + delta]
                if (next) store.selectScene(next.id)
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
            const byId = id => shots().findIndex(item => item.id === id)
            const load = id => {
                // 클릭 도중 새 결과가 추가돼 인덱스가 밀려도 처음 클릭한 기록을 불러온다. 씬이 바뀐 경우는 무시한다.
                const result = shots()[byId(id)]
                if (!result) return
                if (store.restoreResult(result)) NB.toast('기록의 설정을 편집기에 불러왔어요', undoLoad)
                NB.go('editor')
            }
            const useSeed = () => {
                const result = shots()[store.session.shot]
                if (!result) return
                store.useSeed(result.seed)
                NB.toast(`시드 ${result.seed} 적용 · 비우면 다시 무작위`)
            }
            const close = () => {
                store.closeHistory()
                NB.go(store.session.sheet.open && (back === 'board' || back === 'editor') ? back : 'gallery')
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

            NB.on('result-show', (id, thumb) => {
                if (byId(id) < 0) return
                // 시트 헤더에서 현재 크게 보고 있는 썸네일을 다시 클릭하면 기록 블록을 닫는다.
                if (state.open && one() && byId(id) === store.session.shot && !el.contains(thumb)) return close()
                store.showResult(byId(id))
                store.setHistory({ view: 'one' })
                NB.go('history')
            })
            NB.on('result-load', load)
            NB.on('history-open', id => { store.selectScene(id); NB.go('history') })
            NB.on('history-close', close)
            NB.on('history-toggle', () => { if (state.open) close(); else NB.go('history') })
            NB.on('history-view', view => store.setHistory({ view, actual: false }))
            NB.on('history-zoom', mode => zoom(mode === 'actual'))
            NB.on('history-seed', useSeed)
            NB.on('history-scene', delta => stepScene(+delta))
            NB.bind('history', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '이전·다음 기록', run: (event, key) => stepShot(key === 'ArrowRight' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이전·다음 씬', when: one, run: (event, key) => stepScene(key === 'ArrowDown' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '그리드 상하 이동', when: () => !one(), run: (event, key) => stepShot((key === 'ArrowDown' ? 1 : -1) * columns()) },
                { on: ['PageUp', 'PageDown'], run: (event, key) => stepShot(key === 'PageDown' ? 1 : -1) },
                // '전체' 보기에서 Enter는 선택한 기록을 한 장 보기로 크게 연다. 설정 불러오기는 파라미터가 보이는 '한 장' 보기에서만 수행한다.
                { on: 'Enter', label: '크게 보기', when: () => !one(), run: () => store.setHistory({ view: 'one' }) },
                { on: 'Enter', when: one, run: () => load(shots()[store.session.shot]?.id) },
                { on: 'V', run: () => store.setHistory({ view: one() ? 'all' : 'one', actual: false }) },
                { on: 'Z', run: () => zoom(!state.actual) },
                { on: 'S', when: one, run: useSeed },
                { on: 'Escape', run: close },
            ])
            store.watch(['history', 'shot', 'results', 'select', 'data', 'typing', 'zone'], draw)
        },
    }
})(window.NB)
