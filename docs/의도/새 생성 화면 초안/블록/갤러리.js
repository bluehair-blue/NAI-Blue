// 갤러리: 고른 폴더를 두 가지로 본다. `씬` 보기는 씬 카드(그리드) 또는 행(리스트), `이미지` 보기는 그 폴더의 그림 파일을 씬 소속과 상관없이 보인다(store.imageList).
// 상위 폴더를 고르면 그 폴더의 씬이 먼저, 하위 폴더의 씬이 폴더명 소제목 아래 이어진다. 칸에 스크롤 없이 들어가는 만큼을 한 페이지로 나눈다(연속 스크롤 없음).
// 씬 카드의 왼쪽 위 동그라미가 고르는 자리다(고르면 장수가 보이고 대기열에 들어간다). 이미지의 우클릭 메뉴는 바탕/이미지 메뉴.js가 정한다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const TYPE_MS = 900     // 이 시간 안에 이어 누른 숫자는 한 수로 읽는다(1, 2 → 12)
    const FOOT = 48         // 페이지 넘김 줄의 높이(페이지가 둘 이상일 때만 자리를 뺀다)
    const GUESS = { grid: 360, list: 52 }

    /** "수채화 · 상반신 +1": the first two links, then how many more, so a card keeps one line whatever it links. */
    const linkLine = names => names.length ? `${names.slice(0, 2).join(' · ')}${names.length > 2 ? ` +${names.length - 2}` : ''}` : ''
    const linkTitle = (presets, characters) => [presets.length ? `프리셋 · ${presets.join(', ')}` : '', characters.length ? `캐릭터 · ${characters.join(', ')}` : ''].filter(Boolean).join('\n')
    const two = value => String(value).padStart(2, '0')
    const when = at => { const date = new Date(at); return `${date.getMonth() + 1}.${date.getDate()} ${two(date.getHours())}:${two(date.getMinutes())}` }

    NB.blocks.gallery = {
        mount(el) {
            const store = NB.store
            // 저장소로 옮길 것: 갤러리의 보기(scenes | images), 이미지 정렬(new | name), 이미지 보기의 커서와 그 폴더. 다른 블록은 읽지 않는다.
            const view = store.session.gallery ??= { mode: 'scenes', sort: 'new', imageId: '', folder: '', selectMode: false }
            el.innerHTML = '<div class="gallery-head"></div><div class="select-bar" hidden></div><div class="gallery" tabindex="0" aria-label="갤러리"></div><div class="gallery-foot"></div>'
            const head = $('.gallery-head', el)
            const selectBar = $('.select-bar', el)
            const list = $('.gallery', el)
            const foot = $('.gallery-foot', el)
            const scenesMode = () => view.mode === 'scenes'
            const imagesMode = () => view.mode === 'images'
            let preview = null
            const hidePreview = () => { if (preview?.isConnected) NB.hideCard(); preview = null }
            NB.zone({
                name: 'gallery', title: '이미지', letter: 'G', home: true, el: () => el,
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
            const images = () => store.imageList(store.db.folder, { sort: view.sort }).items
            const drawHead = () => {
                const db = store.db
                const parts = db.folder.split('/')
                const layout = db.view
                const pics = imagesMode()
                const option = (action, key, current, text) => `<button type="button" tabindex="-1" data-do="${action}" data-arg="${key}" data-keep-focus ${current ? 'data-current' : ''} aria-pressed="${current}">${text}</button>`
                head.innerHTML = `<div class="zone-head"><b>이미지</b>${NB.zoneKey('gallery')}</div>
                    <button type="button" tabindex="-1" class="crumb" data-do="go" data-arg="folders" title="${esc(db.folder.replaceAll('/', '\\'))}">${icon('folder')}<span>${esc(parts.slice(0, -1).join(' › '))}</span></button>
                    <b>${esc(parts.at(-1))}</b><span class="folder-keys" data-zone-only="gallery"><kbd data-do="folder-step" data-arg="-1" data-keep-focus>PgUp</kbd><kbd data-do="folder-step" data-arg="1" data-keep-focus>PgDn</kbd></span><span class="meta">${pics ? `${NB.count(images().length)}장` : `${store.sceneList().length}개`}</span>
                    <div class="switch mode-toggle">${option('gallery-mode', 'scenes', !pics, '씬')}${option('gallery-mode', 'images', pics, '이미지')}${icon('swap')}<kbd data-zone-only="gallery">I</kbd></div>
                    ${pics ? `<div class="switch sort-toggle">${option('gallery-sort', 'new', view.sort === 'new', '최신순')}${option('gallery-sort', 'name', view.sort === 'name', '이름순')}${icon('swap')}<kbd data-zone-only="gallery">S</kbd></div>`
                        : `<button type="button" tabindex="-1" class="act" data-do="gallery-select-mode" data-keep-focus ${view.selectMode ? 'data-current' : ''}>${icon('check')}씬 선택<kbd data-zone-only="gallery">S</kbd></button>
                           <button type="button" tabindex="-1" class="act dashed head-new" data-do="scene-new">${icon('plus')}새 씬<kbd data-zone-off="folders">Alt+N</kbd></button>`}
                    <div class="switch view-toggle">${option('view', 'grid', layout === 'grid', icon('grid', '그리드'))}${option('view', 'list', layout === 'list', icon('list', '리스트'))}${icon('swap')}<kbd data-zone-only="gallery">V</kbd></div>`
                drawSelectBar()
            }
            const visibleQueued = () => store.sceneList().map(({ scene }) => store.jobOf(scene.id)).filter(job => job && job.state !== 'done')
            const drawSelectBar = () => {
                const on = scenesMode() && view.selectMode
                el.toggleAttribute('data-select-mode', on)
                selectBar.hidden = !on
                if (!on) return
                const jobs = visibleQueued()
                const total = jobs.reduce((sum, job) => sum + job.count, 0)
                const allScenes = store.sceneList()
                const allPicked = allScenes.length > 0 && jobs.length === allScenes.length
                selectBar.innerHTML = `<span class="select-info"><b>씬 선택 모드</b> · 카드를 눌러 바로 선택해요 · <em>${NB.count(jobs.length)}개 · 총 ${NB.count(total)}장</em></span>
                    <span class="select-acts">
                        <button type="button" tabindex="-1" class="act" data-do="gallery-select-all" data-keep-focus>${allPicked ? '선택 해제' : '모두 선택'}<kbd>Ctrl+A</kbd></button>
                        <span class="bulk-count"><span>전체 장수</span>
                            <button type="button" tabindex="-1" class="act" data-do="gallery-bulk-count" data-arg="-1" data-keep-focus ${jobs.length ? '' : 'aria-disabled="true"'}>−1</button>
                            <button type="button" tabindex="-1" class="act" data-do="gallery-bulk-count" data-arg="1" data-keep-focus ${jobs.length ? '' : 'aria-disabled="true"'}>＋1</button>
                            <button type="button" tabindex="-1" class="act" data-do="gallery-bulk-count" data-arg="5" data-keep-focus ${jobs.length ? '' : 'aria-disabled="true"'}>＋5</button>
                        </span>
                        <button type="button" tabindex="-1" class="act select-done" data-do="gallery-select-mode" data-keep-focus>완료<kbd>Esc</kbd></button>
                    </span>`
            }

            // ---- 페이지 나누기: 칸에 스크롤 없이 들어가는 만큼. 카드 줄과 하위 폴더 소제목의 높이를 쌓아 본다 ----
            const measured = {}   // `보기-배치` → 카드 높이, heading → 소제목 높이(위 여백 포함)
            const sizeKey = () => `${view.mode}-${store.db.view}`
            const frame = () => {
                const style = getComputedStyle(list)
                const grid = style.display === 'grid'
                const gap = parseFloat(style.rowGap) || 0
                const item = measured[sizeKey()] ?? GUESS[store.db.view]
                return {
                    gap, item, heading: measured.heading ?? 60,
                    columns: grid ? Math.max(1, style.gridTemplateColumns.split(' ').length) : 1,
                    // 리스트 보기는 맨 위 열 이름 줄이 한 줄을 차지한다.
                    room: el.clientHeight - head.offsetHeight - (selectBar.hidden ? 0 : selectBar.offsetHeight) - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (grid ? 0 : item * 0.5 + gap),
                }
            }
            /** Where each page starts: cards fill rows of `columns`, and a new subfolder starts a row under its heading (repeated at the top of a page). */
            const split = (groups, { gap, item, heading, columns }, room) => {
                const starts = [0]
                let height = 0, inRow = 0, group = ''
                groups.forEach((name, index) => {
                    for (let fresh = 0; fresh < 2; fresh++) {
                        const titled = name !== group
                        const row = titled || inRow === 0 || inRow === columns
                        const cost = row ? (titled ? heading + gap : 0) + item + (height ? gap : 0) : 0
                        if (index > starts.at(-1) && height + cost > room) { starts.push(index); height = 0; inRow = 0; group = ''; continue }
                        height += cost
                        group = name
                        inRow = row ? 1 : inRow + 1
                        break
                    }
                })
                return starts
            }
            const pagesFor = groups => {
                const size = frame()
                const starts = split(groups, size, size.room)
                return starts.length > 1 ? split(groups, size, size.room - FOOT) : starts
            }
            const pageOf = (starts, index) => starts.findLastIndex(start => start <= index)
            // 마지막으로 그린 페이지: 페이지 넘김과 페이지 끝을 넘는 방향키가 쓴다.
            let shown = { ids: [], groups: [], starts: [0], page: 0 }
            const measure = () => {
                const first = $('[data-item]', list)
                const title = $('.group', list)
                let changed = false
                if (first?.offsetHeight && Math.abs((measured[sizeKey()] ?? 0) - first.offsetHeight) >= 2) { measured[sizeKey()] = first.offsetHeight; changed = true }
                if (title?.offsetHeight) {
                    const height = title.offsetHeight + parseFloat(getComputedStyle(title).marginTop)
                    if (Math.abs((measured.heading ?? 0) - height) >= 2) { measured.heading = height; changed = true }
                }
                return changed
            }
            /** Draws one page of `items` (ids and subfolder groups alongside), with the page turner under it. Returns the page's slice. */
            const pageSlice = (ids, groups, current) => {
                const starts = pagesFor(groups)
                const page = pageOf(starts, Math.max(0, ids.indexOf(current)))
                const had = shown.starts.length > 1
                shown = { ids, groups, starts, page }
                foot.innerHTML = NB.pager({ page: page + 1, pages: starts.length, action: 'gallery-page', prevKey: '[', nextKey: ']' })
                // 안내 줄의 '페이지' 항목은 페이지가 둘 이상일 때만 보인다.
                if (had !== starts.length > 1) store.touch('legend')
                return [starts[page], starts[page + 1] ?? ids.length]
            }
            const pickMark = (id, job) => {
                const on = job && job.state !== 'done'
                if (!on) return `<span class="pick"><button type="button" tabindex="-1" class="pick-mark" data-do="scene-queue" data-arg="${id}" data-keep-focus title="고르기 · Space" aria-label="고르기"></button></span>`
                if (view.selectMode) return `<span class="pick" data-on><button type="button" tabindex="-1" class="pick-mark" data-do="scene-queue" data-arg="${id}" data-keep-focus title="고르기 풀기 · Space">${icon('check')}</button></span>`
                return `<span class="pick" data-on><button type="button" tabindex="-1" class="pick-mark" data-do="scene-queue" data-arg="${id}" data-keep-focus title="고르기 풀기 · Space">${icon('check')}</button><button type="button" tabindex="-1" class="pick-count" data-do="scene-count" data-arg="${id}" data-keep-focus title="장수 바꾸기 · 숫자 키">${NB.count(job.count)}장</button></span>`
            }
            const cardStepper = (id, job) => view.selectMode && job && job.state !== 'done'
                ? `<div class="card-stepper" data-keep-focus><button type="button" tabindex="-1" class="step-btn" data-do="scene-step" data-arg="${id}:-1" data-keep-focus title="1장 줄이기">${icon('minus', '1장 줄이기')}</button><button type="button" tabindex="-1" class="step-num" data-do="scene-count" data-arg="${id}" data-keep-focus title="장수 직접 입력">${NB.count(job.count)}장</button><button type="button" tabindex="-1" class="step-btn" data-do="scene-step" data-arg="${id}:1" data-keep-focus title="1장 늘리기">${icon('plus', '1장 늘리기')}</button></div>`
                : ''
            const sceneCard = (entry, heading, current) => {
                const shots = store.resultsOf(entry.id)
                const queued = store.queuedItem(entry.id)
                const job = store.jobOf(entry.id)
                const presets = store.presetsOf(entry).map(preset => preset.name)
                const characters = store.charactersOf(entry).map(character => character.name)
                const links = linkLine([...presets, ...characters])
                const linksHtml = `<p class="card-links" title="${esc(linkTitle(presets, characters))}">${links ? esc(links) : '<span class="none">조합 없음</span>'}</p>`
                const attrs = `data-do="card-open" data-arg="${entry.id}" data-card="${entry.id}" data-item="${entry.id}" ${current ? 'data-current' : ''} ${queued ? `data-queued="${queued.state}"` : ''}`
                const shot = shots.length ? `<img src="${shots[0].image}" alt="">` : icon('noimage', '이미지 없음')
                const pick = pickMark(entry.id, job)
                const stepper = cardStepper(entry.id, job)
                const count = shots.length ? `<button type="button" tabindex="-1" class="shot-count" data-do="history-open" data-arg="${entry.id}" data-keep-focus title="이 씬의 생성 기록 보기">${icon('expand')}${shots.length}</button>` : ''
                const fresh = store.freshOf(entry.id)
                const freshMark = fresh ? `<button type="button" tabindex="-1" class="fresh" data-do="fresh-open" data-arg="${entry.id}" data-keep-focus title="새 결과부터 기록에서 보기 · Alt+S">새 결과 ${NB.count(fresh)}</button>` : ''
                if (store.db.view === 'list') {
                    return `${heading}<div class="card row" ${attrs}>${pick}<div class="card-shot">${shot}</div>
                        <div class="row-name"><b>${esc(entry.name)}</b><span>${esc(cut(entry.prompt, 80)) || '—'}</span></div>
                        ${linksHtml.replace('class="card-links"', 'class="row-cell card-links"')}
                        <div class="row-params" title="Steps · Guidance · Sampler · Rescale · 해상도">${stepper || paramText(entry)}</div>
                        <div class="row-count">${freshMark}${count || '—'}</div></div>`
                }
                return `${heading}<div class="card" ${attrs}><div class="card-shot">${shot}${pick}${count}${freshMark}${stepper}</div><b>${esc(entry.name)}</b>${linksHtml}</div>`
            }
            const picCard = (item, current) => {
                const scene = item.sceneId ? store.sceneOf(item.sceneId) : null
                const owner = scene ? esc(scene.name) : '<span class="none">씬 밖 파일</span>'
                const attrs = `data-do="pic-open" data-arg="${item.id}" data-pic="${item.id}" data-item="${item.id}" ${current ? 'data-current' : ''}`
                if (store.db.view === 'list') {
                    return `<div class="card row pic" ${attrs}><span></span><div class="card-shot"><img src="${item.image}" alt="" loading="lazy"></div>
                        <div class="row-name"><b>${esc(item.name)}</b></div><div class="row-cell">${owner}</div><div class="row-params">${when(item.at)}</div><div class="row-count"></div></div>`
                }
                return `<div class="card pic" ${attrs}><div class="card-shot"><img src="${item.image}" alt="" loading="lazy"></div><b title="${esc(item.name)}">${esc(item.name)}</b><p class="card-links">${owner} · ${when(item.at)}</p></div>`
            }

            const markCurrent = id => {
                for (const card of $$('[data-item]', list)) card.toggleAttribute('data-current', card.dataset.item === id)
                $('[data-current]', list)?.scrollIntoView({ block: 'nearest' })
            }
            const drawScenes = topics => {
                const db = store.db
                // 고른 씬만 바뀌었고 그 씬이 이 페이지에 있으면 카드를 다시 그리지 않고 표시만 옮긴다(방향키 이동 시 이미지 재로딩 방지).
                const same = list.dataset.drawn === `scenes|${db.folder}|${db.view}` && !['data', 'view', 'queue', 'results', 'fresh', 'gallery'].some(topic => topics.has(topic))
                if (same && pageOf(shown.starts, shown.ids.indexOf(db.sceneId)) === shown.page && shown.ids.includes(db.sceneId)) return markCurrent(db.sceneId)
                const scenes = store.sceneList()
                const [from, to] = pageSlice(scenes.map(item => item.scene.id), scenes.map(item => item.group), db.sceneId)
                let group = ''
                const rows = scenes.slice(from, to).map(({ scene: entry, group: folder }) => {
                    const heading = folder !== group ? `<h3 class="group" title="${esc(folder.replaceAll('/', ' › '))}">${icon('folder')}<span>${esc((group = folder).replaceAll('/', ' › '))}</span></h3>` : ''
                    return sceneCard(entry, heading, entry.id === db.sceneId)
                }).join('')
                const columns = db.view === 'list' ? '<div class="row list-head"><span></span><span></span><span>씬</span><span>연결</span><span>파라미터</span><span></span></div>' : ''
                list.innerHTML = rows ? columns + rows : '<p class="none gallery-empty">이 폴더에 씬이 없어요 · Alt+N으로 새 씬 만들기</p>'
                list.dataset.drawn = `scenes|${db.folder}|${db.view}`
                if (topics.has('select') || topics.has('view')) $('[data-current]', list)?.scrollIntoView({ block: 'nearest' })
            }
            const drawImages = topics => {
                const db = store.db
                const all = images()
                if (!all.some(item => item.id === view.imageId)) view.imageId = all[0]?.id ?? ''
                const ids = all.map(item => item.id)
                const [from, to] = pageSlice(ids, ids.map(() => ''), view.imageId)
                const drawn = `images|${db.folder}|${db.view}|${view.sort}|${from}-${to}|${all.length}`
                if (list.dataset.drawn === drawn && !topics.has('view') && !topics.has('data')) return markCurrent(view.imageId)
                const columns = db.view === 'list' ? '<div class="row list-head"><span></span><span></span><span>파일</span><span>씬</span><span>만든 때</span><span></span></div>' : ''
                list.innerHTML = to > from ? columns + all.slice(from, to).map(item => picCard(item, item.id === view.imageId)).join('') : '<p class="none gallery-empty">이 폴더에 이미지 파일이 없어요</p>'
                list.dataset.drawn = drawn
            }
            // 다른 화면에 있어 갤러리가 숨은 동안에는 잴 수 없으므로 그리지 않고, 다시 보일 때(ResizeObserver) 그린다.
            let stale = false
            const drawList = (topics, again = false) => {
                if (!el.clientHeight) { stale = true; return }
                stale = false
                const db = store.db
                if (view.folder !== db.folder) { view.folder = db.folder; view.imageId = '' }
                list.dataset.view = db.view
                list.dataset.mode = view.mode
                if (imagesMode()) drawImages(topics); else drawScenes(topics)
                // 처음 그린 카드의 높이로 한 페이지 개수를 다시 잡는다(창 크기, 보기, 시트 여닫기에 따라 달라진다).
                if (measure() && !again) { list.dataset.drawn = ''; drawList(new Set(['view']), true) }
            }
            // 칸의 크기가 바뀌면(창 크기, 시트·기록 여닫기, 경계선 끌기) 한 페이지 개수를 다시 잰다.
            let resizing = 0
            new ResizeObserver(() => {
                cancelAnimationFrame(resizing)
                // 카드는 이미 새 폭으로 다시 흘렀으므로, 그 높이를 먼저 재고 나눈다.
                resizing = requestAnimationFrame(() => {
                    if (!el.clientHeight) return
                    const remeasured = measure()
                    if (stale || remeasured || pagesFor(shown.groups).join() !== shown.starts.join()) { list.dataset.drawn = ''; drawList(new Set(['view'])) }
                })
            }).observe(el)

            // ---- 커서와 페이지 ----------------------------------------------------------
            const currentId = () => imagesMode() ? view.imageId : store.db.sceneId
            const select = id => {
                if (!id) return
                if (imagesMode()) { hidePreview(); view.imageId = id; store.touch('gallery') } else store.selectScene(id)
            }
            /** Up and down look for the nearest card in the next visual row, so they work across subfolder headings and in both views. */
            const neighbour = key => {
                const cards = $$('[data-item]', list)
                const index = cards.findIndex(card => card.dataset.item === currentId())
                if (index < 0) return cards[0]
                if (key === 'ArrowLeft' || key === 'ArrowRight') return cards[index + (key === 'ArrowRight' ? 1 : -1)]
                const box = cards[index].getBoundingClientRect()
                const down = key === 'ArrowDown'
                const beyond = cards.map(card => ({ card, box: card.getBoundingClientRect() })).filter(item => down ? item.box.top > box.top + 4 : item.box.top < box.top - 4)
                if (!beyond.length) return null
                const edge = down ? Math.min(...beyond.map(item => item.box.top)) : Math.max(...beyond.map(item => item.box.top))
                return beyond.filter(item => Math.abs(item.box.top - edge) < 4).sort((a, b) => Math.abs(a.box.left - box.left) - Math.abs(b.box.left - box.left))[0].card
            }
            /** The card a key leads to; past the edge of the page it goes on into the next or previous page. */
            const target = key => {
                const near = neighbour(key)?.dataset.item
                if (near) return near
                const { ids } = shown
                const index = ids.indexOf(currentId())
                const page = pageOf(shown.starts, index)
                // 방향키가 페이지 끝을 넘으면 옆 페이지로: 좌우는 한 칸, 위아래는 한 줄(그리드의 열 수)만큼이되 옆 페이지 안에 머문다.
                const columns = frame().columns
                if (key === 'ArrowRight' || key === 'ArrowLeft') return ids[index + (key === 'ArrowRight' ? 1 : -1)]
                if (key === 'ArrowDown') return page < shown.starts.length - 1 ? ids[Math.min(Math.max(index + columns, shown.starts[page + 1]), ids.length - 1)] : null
                return page > 0 ? ids[Math.min(Math.max(index - columns, shown.starts[page - 1]), shown.starts[page] - 1)] : null
            }
            const move = (key, sweep) => {
                const next = target(key.replace('Shift+', ''))
                if (!next || next === currentId()) return
                // 파일 탐색기처럼 Shift+방향키로 이동하면 지나간 씬이 차례로 골라진다.
                if (sweep && !store.queuedItem(store.db.sceneId)) store.addQueue(store.db.sceneId)
                select(next)
                if (sweep && !store.queuedItem(next)) store.addQueue(next)
            }
            const goPage = number => {
                const page = NB.clamp(Math.round(number) || 1, 1, shown.starts.length) - 1
                if (page !== shown.page) select(shown.ids[shown.starts[page]])
            }

            // ---- 고르기와 장수 ---------------------------------------------------------
            const queueAll = () => {
                const scenes = store.sceneList().map(item => item.scene)
                const missing = scenes.filter(entry => !store.queuedItem(entry.id))
                if (missing.length) {
                    const added = missing.filter(entry => store.addQueue(entry.id)).length
                    NB.toast(`표시된 씬 ${added}개를 골랐어요 · 다시 누르면 모두 풀려요`)
                } else store.unqueue(scenes.map(entry => entry.id))
            }
            /** Picks every scene from the current one to the clicked one, the way Shift+click picks a run of files. */
            const queueRange = id => {
                const ids = store.sceneList().map(item => item.scene.id)
                const [from, to] = [ids.indexOf(store.db.sceneId), ids.indexOf(id)].sort((a, b) => a - b)
                for (const each of ids.slice(Math.max(0, from), to + 1)) if (!store.queuedItem(each)) store.addQueue(each)
                store.selectScene(id)
            }
            /** Sets how many pictures a scene asks for; picking it when it was not picked. 0 takes it back. `base` is what a finished job already made. */
            const setCount = (id, count, base = 0) => {
                const job = store.jobOf(id)
                if (!(count > 0)) { if (job && job.state !== 'done') store.toggleQueue(id); return }
                store.setJob(id, null, base + count)
            }
            let typed = { id: '', text: '', at: 0, base: 0 }
            const typeCount = digit => {
                const id = store.db.sceneId
                if (!id) return
                const now = Date.now()
                if (typed.id !== id || now - typed.at > TYPE_MS) {
                    const job = store.jobOf(id)
                    // 다 만든 씬은 숫자만큼 더 만든다(고르기를 다시 하는 것과 같은 뜻).
                    typed = { id, text: '', at: now, base: job?.state === 'done' ? job.done : 0 }
                }
                // 네 자리(최대 9999)를 넘는 숫자는 받지 않는다(앞자리를 잘라 0000이 되면 고르기가 풀려 버린다).
                if (typed.text.length >= 4) return
                typed.text = `${typed.text}${digit}`.replace(/^0+(?=\d)/, '')
                typed.at = now
                setCount(id, Number(typed.text), typed.base)
            }
            /** The mouse way to the same number: a small box beside the picked count. Enter or leaving it sets the count, Esc cancels. */
            const editCount = (id, anchor) => {
                const job = store.jobOf(id)
                if (!job || job.state === 'done') return
                typed.id = ''
                const card = NB.floatCard(anchor, `<label class="count-edit">장수<input type="number" min="0" max="9999" value="${job.count}"></label>`)
                const input = $('input', card)
                let done = false
                const finish = commit => {
                    if (done) return
                    done = true
                    if (commit && input.value !== '') setCount(id, NB.clamp(Math.round(Number(input.value)) || 0, 0, 9999))
                    NB.hideCard()
                    list.focus()
                }
                // 떠 있는 카드는 블록 밖이라, 키가 문서의 키맵으로 넘어가면 포커스가 갤러리로 끌려간다.
                input.addEventListener('keydown', event => { event.stopPropagation(); if (event.key === 'Enter') finish(true); else if (event.key === 'Escape') finish(false) })
                // 누른 손을 떼는 처리(입력.js)가 끝나면 포커스를 블록으로 되돌리므로, 그 뒤에 칸으로 옮긴다.
                setTimeout(() => {
                    input.focus()
                    input.select()
                    input.addEventListener('blur', () => finish(true))
                })
            }

            // ---- 이미지 보기: 열기와 메뉴 ------------------------------------------------
            const imageOf = id => images().find(item => item.id === id)
            const cardOf = id => $$('[data-item]', list).find(card => card.dataset.item === id)
            /** A scene's picture opens in that scene's history; a file of no scene is shown larger beside its card. */
            const openImage = item => {
                if (!item) return
                if (!item.result) {
                    if (preview?.isConnected) return hidePreview()
                    preview = NB.floatCard(cardOf(item.id) ?? list, `<img src="${item.image}" alt=""><p class="pic-name">${esc(item.name)} · 씬 밖 파일</p>`, 'pic-preview')
                    return
                }
                store.selectScene(item.sceneId)
                store.flush()
                store.showResult(store.sceneResults().indexOf(item.result))
                store.setHistory({ scope: 'scene', view: 'one' })
                NB.go('history')
            }
            const openMenu = (item, at, byMenuKey = false) => { if (item) { hidePreview(); NB.imageMenu(item, at, { byMenuKey }) } }
            list.addEventListener('contextmenu', event => {
                const card = event.target.closest('[data-pic]')
                if (!card) return
                event.preventDefault()
                select(card.dataset.pic)
                openMenu(imageOf(card.dataset.pic), { x: event.clientX, y: event.clientY })
            })
            document.addEventListener('mousedown', event => { if (preview?.isConnected && !preview.contains(event.target)) hidePreview() }, true)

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
            const setMode = mode => {
                if (view.mode === mode) return
                hidePreview()
                view.mode = mode
                if (mode === 'images') view.selectMode = false
                store.touch('gallery', 'legend')
            }
            const toggleSelectMode = () => {
                if (!scenesMode()) return
                view.selectMode = !view.selectMode
                store.touch('gallery', 'legend')
            }
            const stepSceneCount = (id, delta) => {
                const job = store.jobOf(id)
                if (!job || job.state === 'done') return
                store.setJob(id, null, Math.max(1, job.count + delta))
            }
            const bulkStepCount = delta => {
                const jobs = visibleQueued()
                if (!jobs.length) { NB.toast('먼저 씬을 하나 이상 골라 주세요'); return }
                for (const job of jobs) store.setJob(job.sceneId, null, Math.max(1, job.count + delta))
            }
            const setSort = sort => { view.sort = sort; store.touch('gallery') }


            // 프리셋·캐릭터 화면의 'scene-open'(내비)과 이름이 겹치지 않게 카드 열기는 따로 둔다.
            NB.on('card-open', (id, card, event) => {
                if (view.selectMode) { store.selectScene(id); return store.toggleQueue(id) }
                if (event.ctrlKey || event.metaKey) return store.toggleQueue(id)
                if (event.shiftKey) return queueRange(id)
                // 이미 열려 있는 씬 카드를 다시 클릭하면 시트를 닫는다. 습관적인 더블클릭의 두 번째 클릭으로는 닫지 않는다.
                if (id === store.db.sceneId && store.session.sheet.open && event.detail === 1) return NB.closeSheet()
                store.selectScene(id)
                NB.go('editor')
            })
            NB.on('scene-queue', id => { typed.id = ''; store.toggleQueue(id) })
            NB.on('scene-count', (id, button) => editCount(id, button))
            NB.on('scene-step', arg => { const [id, delta] = String(arg).split(':'); stepSceneCount(id, +delta) })
            NB.on('gallery-select-mode', toggleSelectMode)
            NB.on('gallery-select-all', () => queueAll())
            NB.on('gallery-bulk-count', delta => bulkStepCount(+delta))

            NB.on('pic-open', id => { select(id); store.flush(); openImage(imageOf(id)) })
            NB.on('gallery-page', page => goPage(+page))
            NB.on('gallery-mode', setMode)
            NB.on('gallery-sort', setSort)
            NB.on('folder-step', direction => stepFolder(+direction))
            NB.on('scene-new', newScene)
            NB.on('view', layout => store.setView(layout))
            NB.bind('gallery', [
                { on: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'], caps: ['← → ↑ ↓'], label: '선택', run: (event, key) => move(key, false) },
                { on: 'Enter', label: '열기', run: () => { if (imagesMode()) openImage(imageOf(view.imageId)); else NB.go('editor') } },
                { on: 'Space', label: '고르기', when: scenesMode, run: () => { typed.id = ''; store.toggleQueue(store.db.sceneId) } },
                { on: 'Space', when: imagesMode, run: () => openImage(imageOf(view.imageId)) },
                { on: ['Shift+ArrowLeft', 'Shift+ArrowRight', 'Shift+ArrowUp', 'Shift+ArrowDown'], caps: ['Shift+방향키'], label: '이어 고르기', when: scenesMode, run: (event, key) => move(key, true) },
                { on: 'Ctrl+A', label: '모두 고르기', when: scenesMode, run: queueAll },
                // 내비의 '숫자만으로 화면 전환'보다 먼저 받는다. 이미지 보기에서는 넘겨서 화면 전환이 된다.
                { on: /^[0-9]$/, caps: ['0~9'], label: '장수', when: scenesMode, run: (event, key) => typeCount(key) },
                { on: NB.imageMenuKeys, caps: ['M'], label: '메뉴', when: imagesMode, run: (event, key) => openMenu(imageOf(view.imageId), cardOf(view.imageId) ?? list, key !== 'M') },
                { on: ['[', ']'], caps: ['[ ]'], label: '페이지', when: () => shown.starts.length > 1, run: (event, key) => goPage(shown.page + 1 + (key === ']' ? 1 : -1)) },
                // 이름 변경은 안내 줄에서 뺐다(안내 줄이 한 줄을 넘지 않게). 새 씬 토스트와 편집 시트가 알린다.
                { on: 'F2', when: scenesMode, run: () => NB.editItem('scene', store.scene()) },
                { on: 'Escape', when: () => Boolean(preview?.isConnected), run: hidePreview },
                { on: 'Escape', caps: ['Esc'], label: '선택 모드 끝내기', when: () => scenesMode() && view.selectMode && !store.session.sheet.open, run: toggleSelectMode },
                { on: 'Escape', caps: ['Esc'], label: '시트 닫기', when: () => store.session.sheet.open, run: () => NB.closeSheet() },
                { on: ['PageUp', 'PageDown'], run: (event, key) => stepFolder(key === 'PageDown' ? 1 : -1) },
                { on: 'V', run: () => store.setView(store.db.view === 'grid' ? 'list' : 'grid') },
                { on: 'I', run: () => setMode(imagesMode() ? 'scenes' : 'images') },
                { on: 'S', when: scenesMode, run: toggleSelectMode },
                { on: 'S', when: imagesMode, run: () => setSort(view.sort === 'new' ? 'name' : 'new') },
            ])
            NB.bind(['gallery', 'board', 'editor'], [{ on: 'Alt+N', run: newScene }])
            store.watch(['folders', 'select', 'view', 'gallery', 'results', 'queue'], drawHead)
            store.watch(['data', 'select', 'view', 'queue', 'results', 'fresh', 'gallery'], drawList)
        },
    }
})(window.NB)
