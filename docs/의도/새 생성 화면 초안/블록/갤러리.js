// 갤러리: 선택한 폴더의 씬을 카드(그리드) 또는 행(리스트)으로 표시한다.
// 상위 폴더를 선택하면 해당 폴더의 씬이 먼저 나오고, 하위 폴더의 씬이 폴더명 소제목 아래 이어진다.
// 마우스: 카드 클릭으로 편집 시트 열기, Ctrl+클릭은 대기열 추가·제외, Shift+클릭은 현재 씬부터 클릭한 씬까지 범위 추가(키보드 Space, Shift+방향키와 동일).
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const MAX_LISTED = 2
    /** At most two names, then "..." so a row never grows with the number of links. The full list stays in the title. */
    const shortList = names => names.length ? `${names.slice(0, MAX_LISTED).join(', ')}${names.length > MAX_LISTED ? ' ...' : ''}` : '—'

    NB.blocks.gallery = {
        mount(el) {
            const store = NB.store
            el.innerHTML = '<div class="gallery-head"></div><div class="gallery" tabindex="0" aria-label="갤러리"></div>'
            const head = $('.gallery-head', el)
            const list = $('.gallery', el)
            NB.zone({
                name: 'gallery', title: '이미지', letter: 'Z', home: true, el: () => el,
                rest: () => list.focus(),
                focus() {
                    // 시트가 화면 전체를 덮는 좁은 폭에서는 갤러리가 가려지므로 시트를 닫고 이동한다.
                    const sheet = $('[data-block="sheet"]')
                    if (store.session.sheet.open && sheet && sheet.offsetWidth >= innerWidth) store.closeSheet(); else store.pruneCharacters()
                    store.flush()
                    list.focus()
                },
            })

            const paramText = entry => {
                const value = name => store.holder(entry, name)[name]
                return `${value('steps')} · ${Number(value('guidance')).toFixed(1)} · ${esc(value('sampler'))} · ${Number(value('rescale')).toFixed(2)} · ${String(value('size')).split(' ')[0]}`
            }
            const drawHead = () => {
                const db = store.db
                const parts = db.folder.split('/')
                const view = db.view
                head.innerHTML = `<div class="zone-head"><b>이미지</b>${NB.zoneKey('gallery')}</div>
                    <button type="button" tabindex="-1" class="crumb" data-do="go" data-arg="folders" title="${esc(db.folder.replaceAll('/', '\\'))}">${icon('folder')}<span>${esc(parts.slice(0, -1).join(' › '))}</span></button>
                    <b>${esc(parts.at(-1))}</b><span class="folder-keys" data-zone-only="gallery"><kbd data-do="folder-step" data-arg="-1" data-keep-focus>PgUp</kbd><kbd data-do="folder-step" data-arg="1" data-keep-focus>PgDn</kbd></span><span class="meta">${store.sceneList().length}개</span>
                    <button type="button" tabindex="-1" class="act dashed head-new" data-do="scene-new">${icon('plus')}새 씬<kbd data-zone-off="folders">Alt+N</kbd></button>
                    <div class="switch view-toggle">
                        <button type="button" tabindex="-1" data-do="view" data-arg="grid" data-keep-focus ${view === 'grid' ? 'data-current' : ''} aria-pressed="${view === 'grid'}">${icon('grid', '그리드')}</button>
                        <button type="button" tabindex="-1" data-do="view" data-arg="list" data-keep-focus ${view === 'list' ? 'data-current' : ''} aria-pressed="${view === 'list'}">${icon('list', '리스트')}</button>
                        ${icon('swap')}<kbd data-zone-only="gallery">V</kbd></div>`
            }
            const drawList = topics => {
                const db = store.db
                const view = db.view
                // 선택된 씬만 바뀐 경우 카드를 다시 렌더링하지 않고 선택 표시만 갱신한다(방향키 이동 시 이미지 재로딩 방지).
                if (!['data', 'view', 'queue', 'results'].some(topic => topics.has(topic)) && list.dataset.folder === db.folder) {
                    for (const card of $$('[data-card]', list)) card.toggleAttribute('data-current', card.dataset.card === db.sceneId)
                    $('[data-current]', list)?.scrollIntoView({ block: 'nearest' })
                    return
                }
                list.dataset.folder = db.folder
                list.dataset.view = view
                let group = ''
                const rows = store.sceneList().map(({ scene: entry, group: folder }) => {
                    const shots = store.resultsOf(entry.id)
                    const queued = store.queuedItem(entry.id)
                    const presets = store.presetsOf(entry).map(preset => preset.name)
                    const characters = store.charactersOf(entry).map(character => character.name)
                    const attrs = `data-do="scene-open" data-arg="${entry.id}" data-card="${entry.id}" ${entry.id === db.sceneId ? 'data-current' : ''} ${queued ? `data-queued="${queued.state}"` : ''}`
                    const shot = shots.length ? `<img src="${shots[0].image}" alt="">` : icon('noimage', '이미지 없음')
                    // 대기열 배지는 토글 버튼이다: 등록된 씬은 순번을 클릭해 제외하고, 미등록 씬은 호버 시 나타나는 ＋로 추가한다.
                    const mark = `<button type="button" tabindex="-1" class="${queued ? 'q-badge' : 'card-queue'}" data-do="scene-queue" data-arg="${entry.id}" data-keep-focus title="${queued ? '대기열에서 제외' : '대기열에 추가'}">${queued ? orders(store.queueOrders(entry.id)) : icon('plus')}</button>`
                    const count = shots.length ? `<button type="button" tabindex="-1" class="shot-count" data-do="history-open" data-arg="${entry.id}" title="이 씬의 생성 기록 보기">${icon('expand')}${shots.length}</button>` : ''
                    const heading = folder !== group ? `<h3 class="group">${icon('folder')}${esc((group = folder).replaceAll('/', ' › '))}</h3>` : ''
                    if (view === 'list') {
                        return `${heading}<div class="card row" ${attrs}>
                            <div class="card-shot">${mark}${shot}</div>
                            <div class="row-name"><b>${esc(entry.name)}</b><span>${esc(cut(entry.prompt, 80)) || '—'}</span></div>
                            <div class="row-cell" title="${esc(presets.join(', '))}">${esc(shortList(presets))}</div>
                            <div class="row-cell" title="${esc(characters.join(', '))}">${esc(shortList(characters))}</div>
                            <div class="row-params" title="Steps · Guidance · Sampler · Rescale · 해상도">${paramText(entry)}</div>
                            <div class="row-count">${count || '—'}</div></div>`
                    }
                    const chips = [
                        ...presets.map(name => `<span class="chip">${esc(name)}</span>`),
                        ...characters.map(name => `<span class="chip who">${esc(name)}</span>`),
                    ].join('')
                    return `${heading}<div class="card" ${attrs}>
                        <div class="card-shot">${mark}${shot}${count}</div>
                        <b>${esc(entry.name)}</b><p class="card-chips">${chips || '<span class="none">조합 없음</span>'}</p></div>`
                }).join('')
                const columns = view === 'list' ? '<div class="row list-head"><span></span><span>씬</span><span>프리셋</span><span>캐릭터</span><span>파라미터</span><span></span></div>' : ''
                list.innerHTML = rows ? columns + rows : '<p class="none gallery-empty">이 폴더에 씬이 없어요 · Alt+N으로 새 씬 만들기</p>'
                if (topics.has('select') || topics.has('view')) $('[data-current]', list)?.scrollIntoView({ block: 'nearest' })
            }

            /** Up and down look for the nearest card in the next visual row, so they work across subfolder headings and in both views. */
            const neighbour = key => {
                const cards = $$('[data-card]', list)
                const index = cards.findIndex(card => card.dataset.card === store.db.sceneId)
                if (index < 0) return cards[0]
                if (key === 'ArrowLeft' || key === 'ArrowRight') return cards[index + (key === 'ArrowRight' ? 1 : -1)]
                const box = cards[index].getBoundingClientRect()
                const down = key === 'ArrowDown'
                const beyond = cards.map(card => ({ card, box: card.getBoundingClientRect() })).filter(item => down ? item.box.top > box.top + 4 : item.box.top < box.top - 4)
                if (!beyond.length) return null
                const edge = down ? Math.min(...beyond.map(item => item.box.top)) : Math.max(...beyond.map(item => item.box.top))
                return beyond.filter(item => Math.abs(item.box.top - edge) < 4).sort((a, b) => Math.abs(a.box.left - box.left) - Math.abs(b.box.left - box.left))[0].card
            }
            const move = (key, sweep) => {
                const next = neighbour(key.replace('Shift+', ''))?.dataset.card
                if (!next || next === store.db.sceneId) return
                // 파일 탐색기처럼 Shift+방향키로 이동하면 지나간 씬이 순서대로 대기열에 추가된다.
                if (sweep && !store.queuedItem(store.db.sceneId)) store.addQueue(store.db.sceneId)
                store.selectScene(next)
                if (sweep && !store.queuedItem(next)) store.addQueue(next)
            }
            // 한 씬에 작업이 여러 건 등록된 경우(생산 화면에서 캐릭터별 생성 등) 첫 순번과 추가 개수만 표시한다.
            const orders = list => list.length > 2 ? `${list[0]} +${list.length - 1}` : list.join('·')
            const queueAll = () => {
                const scenes = store.sceneList().map(item => item.scene)
                const missing = scenes.filter(entry => !store.queuedItem(entry.id))
                if (missing.length) {
                    const added = missing.filter(entry => store.addQueue(entry.id)).length
                    NB.toast(`표시된 씬 ${added}개를 대기열에 추가했어요 · 다시 누르면 제외돼요`)
                } else store.unqueue(scenes.map(entry => entry.id))
            }
            /** Queues every scene from the current one to the clicked one, the way Shift+click picks a run of files. */
            const queueRange = id => {
                const ids = store.sceneList().map(item => item.scene.id)
                const [from, to] = [ids.indexOf(store.db.sceneId), ids.indexOf(id)].sort((a, b) => a - b)
                for (const each of ids.slice(Math.max(0, from), to + 1)) if (!store.queuedItem(each)) store.addQueue(each)
                store.selectScene(id)
            }
            const stepFolder = direction => {
                const paths = store.folderRows('', true).map(row => row.path)
                const index = paths.indexOf(store.db.folder)
                if (paths.length) store.selectFolder(paths[(Math.max(0, index) + direction + paths.length) % paths.length])
            }
            const newScene = () => {
                const entry = store.newScene()
                // 새 씬은 첫 단계(프롬프트)부터 연다. 기존 씬 전환 시에는 직전에 보던 단계를 유지한다.
                store.setStep('prompt')
                NB.go('editor')
                NB.toast(`새 씬 생성 · ${entry.name} (갤러리에서 F2로 이름 변경)`)
            }

            NB.on('scene-open', (id, card, event) => {
                if (event.ctrlKey || event.metaKey) return store.toggleQueue(id)
                if (event.shiftKey) return queueRange(id)
                // 이미 열려 있는 씬 카드를 다시 클릭하면 시트를 닫는다. 습관적인 더블클릭의 두 번째 클릭으로는 닫지 않는다.
                if (id === store.db.sceneId && store.session.sheet.open && event.detail === 1) return NB.closeSheet()
                store.selectScene(id)
                NB.go('editor')
            })
            NB.on('scene-queue', id => { store.toggleQueue(id) })
            NB.on('folder-step', direction => stepFolder(+direction))
            NB.on('scene-new', newScene)
            NB.on('view', view => store.setView(view))
            NB.bind('gallery', [
                { on: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], caps: ['← → ↑ ↓'], label: '선택', run: (event, key) => move(key, false) },
                { on: 'Enter', label: '열기', run: () => NB.go('editor') },
                { on: 'Space', label: '대기열 추가·제외', run: () => { store.toggleQueue(store.db.sceneId) } },
                { on: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'], caps: ['Shift+방향키'], label: '범위 대기열 추가', run: (event, key) => move(key, true) },
                { on: 'Ctrl+A', label: '전체 대기열 추가·제외', run: queueAll },
                { on: 'F2', label: '이름 변경', run: () => NB.editItem('scene', store.scene()) },
                { on: 'Escape', caps: ['Esc'], label: '시트 닫기', when: () => store.session.sheet.open, run: () => store.closeSheet() },
                { on: ['PageUp', 'PageDown'], run: (event, key) => stepFolder(key === 'PageDown' ? 1 : -1) },
                { on: 'V', run: () => store.setView(store.db.view === 'grid' ? 'list' : 'grid') },
            ])
            NB.bind(['gallery', 'board', 'editor', 'tray'], [{ on: 'Alt+N', run: newScene }])
            store.watch(['folders', 'select', 'view'], drawHead)
            store.watch(['data', 'select', 'view', 'queue', 'results'], drawList)
        },
    }
})(window.NB)
