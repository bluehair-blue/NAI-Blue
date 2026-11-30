// 자료 화면(프리셋 · 캐릭터): 왼쪽 폴더 | 가운데 목록 | 오른쪽 편집. 두 화면이 같은 블록 세 개와 같은 키를 쓰고, 편집 단계만 다르다.
// 프리셋: 1 프롬프트 → 2 UC → 3 쓰는 씬. 캐릭터: 1 프롬프트 → 2 UC → 3 레퍼런스 → 4 시험 생성 → 5 쓰는 씬.
// 값은 상태.js의 자료 액션(addItem, patchItem, removeItems …)으로만 바꾼다. 지운 항목은 데이터 화면의 휴지통으로 가고, '쓰는 씬'은 내비의 scene-open 액션으로 이미지 화면에서 연다.
// HTML의 마운트 요소가 data-kind="presets" 또는 "characters"로 어느 화면인지 정한다. 한 화면을 빼려면 그 화면 묶음(.pg)과 내비의 PAGES 한 줄을 지운다.
;(NB => {
    const { $, $$, esc, cut, icon } = NB
    const F = NB.fields
    const ALL = '*'
    const KINDS = {
        presets: { kind: 'preset', word: '프리셋', unit: '개', view: 'list', steps: [['prompt', '프롬프트'], ['uc', 'UC'], ['used', '쓰는 곳']] },
        characters: { kind: 'character', word: '캐릭터', unit: '명', view: 'card', steps: [['prompt', '프롬프트'], ['uc', 'UC'], ['refs', '레퍼런스'], ['test', '시험 생성'], ['used', '쓰는 씬']] },
    }
    const REF_TYPES = [['character', '캐릭터'], ['style', '스타일'], ['both', '캐릭터 & 스타일']]
    const REF_MAX = 10
    // 화면별 보기 상태. 세 블록이 이 상태와 'lib' 토픽으로만 이어진다(tests는 이번 세션의 시험 생성 결과, testing은 뽑는 중인 요청).
    const states = {}
    const stateOf = page => states[page] ??= { folder: ALL, pick: NB.picker(), query: '', view: KINDS[page].view, step: KINDS[page].steps[0][0], help: false, tests: new Map(), testing: null }
    const zoneOf = (page, part) => `${page}-${part}`
    const folderOf = item => item.folder || NB.store.NO_FOLDER
    /** The items the list shows: the chosen folder's, narrowed by the search, in folder order. */
    const shown = page => {
        const store = NB.store
        const { kind } = KINDS[page]
        const state = stateOf(page)
        const folders = store.libFolders(kind)
        const needle = state.query.trim().toLowerCase()
        return store.libItems(kind)
            .filter(item => (state.folder === ALL || folderOf(item) === state.folder) && (!needle || `${item.name} ${item.prompt}`.toLowerCase().includes(needle)))
            .sort((a, b) => folders.indexOf(folderOf(a)) - folders.indexOf(folderOf(b)))
    }
    const current = page => NB.store.libItem(KINDS[page].kind, stateOf(page).pick.cursor)
    // 블록마다 다른 화면의 같은 동작을 부르므로, 액션 이름은 하나로 두고 인자의 화면 키로 가른다.
    const acts = {}
    const on = (name, method) => NB.on(name, (arg, ...rest) => { const [page, value] = String(arg).split(/:(.*)/s); acts[page]?.[method](value, ...rest) })
    for (const [name, method] of [['lib-folder-new', 'newFolder'], ['lib-pick', 'pick'], ['lib-enter', 'enter'], ['lib-check', 'check'], ['lib-view', 'view'], ['lib-help', 'help'], ['lib-add', 'add'], ['lib-copy', 'copy'],
        ['lib-remove', 'remove'], ['lib-move', 'move'], ['lib-export', 'export'], ['lib-import', 'import'], ['lib-step', 'step'], ['lib-ref-add', 'refAdd'], ['lib-ref-drop', 'refDrop'], ['lib-test', 'test'], ['lib-cover', 'cover'], ['lib-find-clear', 'findClear']]) on(name, method)
    // 프리셋의 '쓰는 씬'에서 캐릭터를 누르면 캐릭터 화면으로 건너가 그 캐릭터의 편집을 연다.
    NB.on('character-open', id => {
        const store = NB.store
        if (!store.characterOf(id)) return
        const state = stateOf('characters')
        store.closeSheet()
        store.setPage('characters')
        Object.assign(state, { folder: ALL, query: '', step: KINDS.characters.steps[0][0], help: false })
        state.pick.picked.clear()
        state.pick.cursor = id
        store.touch('lib')
        store.flush()
        NB.go('characters-edit')
    })
    const askMove = (kind, word, unit, targets, after) => {
        const store = NB.store
        if (!targets.length) return
        NB.editWindow({
            title: `${word} ${NB.count(targets.length)}${unit} 폴더 옮기기`, note: `있는 폴더: ${store.libFolders(kind).join(' · ')}. 없는 이름을 적으면 새 폴더가 생겨요.`,
            fields: [{ key: 'folder', label: '폴더 이름', value: folderOf(store.libItem(kind, targets[0])) }],
            save: values => { after(store.moveItems(kind, targets, values.folder)) },
        })
    }

    NB.blocks['lib-folders'] = {
        mount(el) {
            const store = NB.store
            const page = el.dataset.kind
            const { kind, word } = KINDS[page]
            const state = stateOf(page)
            const name = zoneOf(page, 'folders')
            const ask = (title, value, save) => NB.editWindow({ title, fields: [{ key: 'name', label: '폴더 이름', value }], save: values => save(values.name) })
            const newFolder = () => ask(`${word} 폴더 추가`, '', text => {
                const made = store.addLibFolder(kind, text)
                if (!made) { NB.toast('비어 있거나 이미 있는 이름이에요'); return false }
                state.folder = made
                store.touch('lib')
            })
            const rename = () => {
                if (state.folder === ALL || state.folder === store.NO_FOLDER) { NB.toast('이 폴더는 이름을 바꿀 수 없어요'); return }
                ask('폴더 이름 변경', state.folder, text => {
                    if (!store.renameLibFolder(kind, state.folder, text)) { NB.toast('비어 있거나 이미 있는 이름이에요'); return false }
                    state.folder = text.trim()
                    store.touch('lib')
                })
            }
            ;(acts[page] ??= {}).newFolder = newFolder
            NB.menuBlock(el, {
                name, page, title: '폴더', home: zoneOf(page, 'list'), homeLabel: '목록으로', topics: ['data', 'lib'],
                rows() {
                    const items = store.libItems(kind)
                    const folders = store.libFolders(kind)
                    if (state.folder !== ALL && !folders.includes(state.folder)) state.folder = ALL
                    return [{ id: ALL, label: '전체', meta: items.length }, ...folders.map(folder => ({ id: folder, label: folder, meta: items.filter(item => folderOf(item) === folder).length }))]
                },
                current: () => state.folder,
                choose: id => { state.folder = id; store.touch('lib') },
                head: () => `<button type="button" tabindex="-1" class="act" data-do="lib-folder-new" data-arg="${page}" data-keep-focus>${icon('plus', '폴더 추가')}<kbd data-zone-only="${name}">Alt+N</kbd></button>`,
                keys: [{ on: 'Alt+N', run: newFolder }, { on: 'F2', label: '폴더 이름 변경', run: rename }],
            })
            NB.digitFree.push(name)
        },
    }

    NB.blocks['lib-list'] = {
        mount(el) {
            const store = NB.store
            const page = el.dataset.kind
            const { kind, word, unit, steps } = KINDS[page]
            const state = stateOf(page)
            const name = zoneOf(page, 'list')
            const editZone = zoneOf(page, 'edit')
            el.classList.add('pg-main')
            NB.zone({ name, title: word, letter: 'Z', page, home: true, el: () => el, focus() { body.focus(); store.touch('lib') } })
            NB.digitFree.push(name)
            const GUIDE = [
                [`${word} 만들기`, `<em>새 ${word}</em>${NB.kbd('Alt+N')}를 누르면 지금 폴더에 하나가 생기고 오른쪽 <em>편집</em>으로 넘어가요. 이미지 화면에서 씬 프롬프트를 <em>프리셋으로 저장</em>하거나 캐릭터를 적어도 여기에 모여요.`],
                ['분류하고 찾기', `왼쪽 <em>폴더</em>${NB.kbd('Alt+A')}에서 폴더를 고르거나 ${NB.kbd('/')}로 이름·프롬프트를 찾아요. ${NB.kbd('Space')}로 여러 개를 고른 뒤 <em>폴더 옮기기</em>${NB.kbd('M')}, <em>복제</em>${NB.kbd('Ctrl+D')}, <em>삭제</em>${NB.kbd('Delete')}를 한꺼번에 해요.`],
                ['고치기', `${NB.kbd('Enter')}로 오른쪽 <em>편집</em>${NB.kbd('Alt+C')}에 들어가 ${steps.map(([, title], index) => `${index + 1} ${title}`).join(' → ')} 순서로 고쳐요. ${NB.kbd('Tab')}은 다음 칸, ${NB.kbd('Enter')}는 다음 단계예요.`],
                [kind === 'preset' ? '쓰는 곳 확인' : '쓰는 씬 확인', `마지막 단계 <em>${kind === 'preset' ? '쓰는 곳' : '쓰는 씬'}</em>에서 이 ${word}${kind === 'preset' ? '을 연결한 씬과 캐릭터를 보고, 누르면 그 편집이 열려요' : '를 연결한 씬을 보고, 누르면 이미지 화면에서 그 씬이 열려요'}. 고친 내용은 다음 생성부터 반영돼요.`],
            ]
            el.innerHTML = `<div class="pg-head"><div class="zone-head"><b>${word}</b>${NB.zoneKey(name)}<span data-help></span></div><b data-sel></b><span class="meta" data-count></span>
                    <label class="pg-find">${icon('search')}<input data-find placeholder="이름·프롬프트 찾기" spellcheck="false" aria-label="${word} 찾기"><button type="button" tabindex="-1" class="icon-btn" data-do="lib-find-clear" data-arg="${page}" data-keep-focus hidden>${icon('close', '검색어 지우기')}</button><kbd data-zone-only="${name}">/</kbd></label>
                    <span class="right"><span data-openers></span>
                        <button type="button" tabindex="-1" class="act" data-do="lib-import" data-arg="${page}" data-keep-focus>가져오기<kbd data-zone-only="${name}">Ctrl+I</kbd></button>
                        <button type="button" tabindex="-1" class="act" data-do="lib-export" data-arg="${page}" data-keep-focus>내보내기<kbd data-zone-only="${name}">Ctrl+E</kbd></button>
                        <span class="switch view-toggle" data-view></span>
                        <button type="button" tabindex="-1" class="act" data-do="lib-add" data-arg="${page}" data-keep-focus>${icon('plus')}새 ${word}<kbd data-zone-off="${zoneOf(page, 'folders')}">Alt+N</kbd></button></span></div>
                <div class="pg-body" tabindex="-1"></div>`
            const body = $('.pg-body', el)
            const find = $('[data-find]', el)
            const typing = () => document.activeElement === find
            const empty = () => !store.libItems(kind).length
            const usedMeta = item => {
                const { scenes, characters } = store.usedIn(kind, item.id)
                return kind === 'preset' && characters.length ? `씬 ${scenes.length} · 캐릭터 ${characters.length}` : `씬 ${scenes.length}`
            }
            const editField = key => $(`[data-block="lib-edit"][data-kind="${page}"]:not([data-embed]) [data-f="${key}"]`)
            const row = item => {
                const pick = state.pick
                const attrs = `data-do="lib-pick" data-dbl="lib-enter" data-arg="${page}:${item.id}" ${item.id === pick.cursor ? 'data-current' : ''} ${pick.picked.has(item.id) ? 'data-on' : ''}`
                const check = `<i class="check" data-do="lib-check" data-arg="${page}:${item.id}">${pick.picked.has(item.id) ? icon('check') : ''}</i>`
                const meta = [kind === 'character' && item.presetIds.length ? `프리셋 ${item.presetIds.length}` : '', kind === 'character' && item.precise ? 'Precise Reference' : '', usedMeta(item)].filter(Boolean).join(' · ')
                const text = kind === 'character' ? store.characterText(item) : item
                return state.view === 'card'
                    ? `<div class="tile" ${attrs}><div class="tile-shot">${item.cover ? `<img src="${item.cover}" alt="">` : icon('noimage')}</div>${check}<b>${esc(item.name)}</b><small>${esc(meta)}</small></div>`
                    : `<div class="item" ${attrs}>${check}<b>${esc(item.name)}</b><small>${esc(cut(text.prompt, 120) || '프롬프트 없음')}${text.uc.trim() ? ` · UC ${esc(cut(text.uc, 40))}` : ''}</small><span class="meta">${esc(meta)}</span></div>`
            }
            const draw = () => {
                if (store.session.page !== page) return
                const all = shown(page)
                // 편집 중에는 이름·폴더를 고쳐 목록 조건에서 벗어나도 고치던 항목을 놓지 않는다.
                if (!(NB.currentZone() === editZone && current(page))) state.pick.fit(all.map(item => item.id))
                $('[data-help]', el).innerHTML = NB.helpButton('lib-help', state.help || empty(), name, page)
                // 좁은 창에서 왼쪽·오른쪽 블록을 여는 버튼. 편집 블록이 이 블록보다 뒤에 등록되므로 그릴 때 만든다.
                $('[data-openers]', el).innerHTML = NB.openers([zoneOf(page, 'folders'), '폴더'], [editZone, '편집'])
                $('[data-sel]', el).textContent = state.folder === ALL ? '전체' : state.folder
                $('[data-count]', el).textContent = `${NB.count(all.length)}${unit}${state.pick.picked.size ? ` · ${NB.count(state.pick.picked.size)}${unit} 고름` : ''}`
                $('[data-do="lib-find-clear"]', el).hidden = !state.query
                $('[data-view]', el).innerHTML = `<button type="button" tabindex="-1" data-do="lib-view" data-arg="${page}:list" data-keep-focus ${state.view === 'list' ? 'data-current' : ''}>${icon('list', '목록 보기')}</button><button type="button" tabindex="-1" data-do="lib-view" data-arg="${page}:card" data-keep-focus ${state.view === 'card' ? 'data-current' : ''}>${icon('grid', '카드 보기')}</button>${icon('swap')}<kbd data-zone-only="${name}">V</kbd>`
                if (empty()) body.innerHTML = NB.guide(`${word} 다루는 순서`, GUIDE, `아직 ${word}${kind === 'preset' ? '이' : '가'} 없어요. ${word}${kind === 'preset' ? '이' : '가'} 생기면 이 안내는 닫히고 제목 옆 물음표로 다시 볼 수 있어요.`)
                else if (!all.length) body.innerHTML = `<p class="none lib-none">${state.query ? '찾는 이름이나 프롬프트가 없어요' : '이 폴더는 비어 있어요'}</p>`
                else {
                    let group
                    const heading = item => state.folder === ALL && folderOf(item) !== group ? `<h4>${esc(group = folderOf(item))}</h4>` : ''
                    body.innerHTML = `<div class="${state.view === 'card' ? 'tiles' : 'items'}">${all.map(item => heading(item) + row(item)).join('')}</div>`
                }
                $('.item[data-current], .tile[data-current]', body)?.scrollIntoView({ block: 'nearest' })
                NB.guideOver(el, state.help && !empty() ? NB.guide(`${word} 다루는 순서`, GUIDE) : '', body)
            }
            const touch = () => store.touch('lib')
            const columns = () => state.view === 'card' ? Math.max(1, getComputedStyle($('.tiles', body) ?? body).gridTemplateColumns.split(' ').length) : 1
            const move = by => {
                if (typing()) { body.focus(); return touch() }
                state.pick.move(shown(page).map(item => item.id), by)
                touch()
            }
            // 편집 블록의 버튼은 고쳐 보고 있는 항목 하나에만('one'), 목록의 키는 고른 것들(없으면 커서)에 적용한다.
            const ids = scope => scope === 'one' ? [state.pick.cursor].filter(Boolean) : state.pick.ids()
            /** True while the list itself is on screen (not the how-to), so its keys act on what is visible. */
            const listing = () => !(state.help || empty())
            const edit = () => { if (current(page)) NB.go(editZone); else NB.toast(`고칠 ${word}${kind === 'preset' ? '이' : '가'} 없어요`) }
            Object.assign(acts[page] ??= {}, {
                pick: id => { state.pick.cursor = id; touch() },
                enter: id => { state.pick.cursor = id; touch(); store.flush(); edit() },
                check: id => { state.pick.cursor = id; state.pick.toggle(id); touch() },
                view: value => { state.view = value ?? (state.view === 'list' ? 'card' : 'list'); touch() },
                help: () => { if (empty()) { NB.toast(`${word}${kind === 'preset' ? '이' : '가'} 없을 때는 안내가 항상 표시돼요`); return } state.help = !state.help; store.touch('lib', 'legend') },
                findClear: () => { state.query = find.value = ''; body.focus(); touch() },
                add() {
                    const item = store.addItem(kind, state.folder === ALL ? '' : state.folder)
                    Object.assign(state, { query: '', step: steps[0][0], help: false })
                    find.value = ''
                    state.pick.picked.clear()
                    state.pick.cursor = item.id
                    touch()
                    store.flush()
                    NB.go(editZone)
                    editField('name')?.focus()
                    editField('name')?.select()
                },
                copy(scope) {
                    const copies = store.copyItems(kind, ids(scope))
                    if (!copies.length) return
                    state.pick.picked.clear()
                    state.pick.cursor = copies.at(-1).id
                    NB.toast(`${word} ${NB.count(copies.length)}${unit} 복제`)
                    touch()
                },
                remove(scope) {
                    const entries = store.removeItems(kind, ids(scope))
                    if (!entries.length) return
                    state.pick.picked.clear()
                    if (NB.currentZone() === editZone) NB.go(name)
                    NB.toast(`${word} ${NB.count(entries.length)}${unit}를 휴지통으로 옮겼어요`, () => store.restoreTrash(entries.map(entry => entry.id)))
                    touch()
                },
                move(scope) {
                    askMove(kind, word, unit, ids(scope), folder => {
                        if (state.folder !== ALL) state.folder = folder
                        state.pick.picked.clear()
                        touch()
                    })
                },
                export() {
                    const list = (state.pick.picked.size ? ids().map(id => store.libItem(kind, id)) : shown(page)).filter(Boolean)
                    if (!list.length) { NB.toast('내보낼 항목이 없어요'); return }
                    NB.backend.saveText(`${word} ${list.length}${unit}.json`, JSON.stringify(list.map(({ name: title, folder, prompt, uc }) => ({ name: title, folder, prompt, uc })), null, 2))
                    NB.toast(`${word} ${NB.count(list.length)}${unit}를 파일로 내보냈어요`)
                },
                async import() {
                    const text = await NB.backend.pickText('.json')
                    if (text === null) return
                    let list = null
                    try { list = JSON.parse(text) } catch { /* 아래에서 형식 오류로 안내 */ }
                    const usable = Array.isArray(list) ? list.filter(entry => entry && typeof entry.name === 'string' && typeof entry.prompt === 'string') : []
                    if (!usable.length) { NB.toast('가져올 수 있는 항목이 없어요 (이름과 프롬프트가 든 JSON 목록이어야 해요)'); return }
                    for (const entry of usable) store.addItem(kind, String(entry.folder ?? ''), { name: entry.name, prompt: entry.prompt, uc: String(entry.uc ?? '') })
                    NB.toast(`${word} ${NB.count(usable.length)}${unit}를 가져왔어요`)
                    touch()
                },
            })
            find.addEventListener('input', () => { state.query = find.value; touch() })
            NB.bind(name, [
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이동', when: () => listing() && state.view === 'list', run: (event, key) => move(key === 'ArrowDown' ? 1 : -1) },
                { on: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], caps: ['← → ↑ ↓'], label: '이동', when: () => listing() && state.view === 'card', run: (event, key) => {
                    if (key === 'ArrowLeft' || key === 'ArrowRight') { if (typing()) return false; return move(key === 'ArrowRight' ? 1 : -1) }
                    move((key === 'ArrowDown' ? 1 : -1) * columns())
                } },
                { on: 'Enter', label: '편집으로', when: listing, run: () => { if (typing()) { body.focus(); return touch() } edit() } },
                { on: 'Space', label: '여러 개 고르기', when: listing, run: () => { if (typing()) return false; state.pick.toggle(); touch() } },
                { on: 'Ctrl+A', when: listing, run: () => { if (typing()) return false; state.pick.all(shown(page).map(item => item.id)); touch() } },
                { on: 'M', label: '폴더 옮기기', when: listing, run: () => { if (typing()) return false; acts[page].move() } },
                { on: 'Ctrl+D', label: '복제', when: listing, run: () => acts[page].copy() },
                { on: 'Delete', label: '삭제', when: listing, run: () => { if (typing()) return false; acts[page].remove() } },
                { on: 'F2', label: '이름 변경', when: listing, run: () => { if (!current(page)) return; state.step = steps[0][0]; touch(); store.flush(); NB.go(editZone); editField('name')?.focus(); editField('name')?.select() } },
                { on: '/', label: '찾기', run: () => { if (typing()) return false; find.focus(); find.select() } },
                { on: 'V', run: () => { if (typing()) return false; acts[page].view() } },
                { on: 'F1', run: () => acts[page].help() },
                { on: 'Ctrl+I', run: () => { acts[page].import() } },
                { on: 'Ctrl+E', run: () => acts[page].export() },
                { on: 'Escape', caps: ['Esc'], label: '폴더로', run: () => {
                    if (state.query) return acts[page].findClear()
                    if (state.help && !empty()) return acts[page].help()
                    if (state.pick.picked.size) { state.pick.picked.clear(); return touch() }
                    NB.go(zoneOf(page, 'folders'))
                } },
            ])
            NB.bind([name, editZone], [{ on: 'Alt+N', run: () => acts[page].add() }])
            store.watch(['data', 'lib', 'zone', 'page', 'trash'], draw)
        },
    }

    NB.blocks['lib-edit'] = {
        mount(el) {
            const store = NB.store
            const page = el.dataset.kind
            const embed = el.hasAttribute('data-embed')
            const { kind, word, unit, steps } = KINDS[page]
            const state = stateOf(page)
            // 생산 팝업에서 시트 자리에 띄우는 캐릭터 편집(data-embed)은 캐릭터 화면과 별도 단계·영역(character-sheet)을 쓰고 시험 생성 결과만 공유한다.
            const slot = embed ? 'character-sheet' : page
            const view = embed ? { step: steps[0][0], testing: null, owner: '' } : state
            const name = embed ? 'character-sheet' : zoneOf(page, 'edit')
            const listZone = zoneOf(page, 'list')
            el.classList.add('pg-side')
            el.tabIndex = -1
            let lastField = null
            const active = () => embed
                ? store.session.page === 'images' && store.session.sheet.open && store.session.sheet.kind === 'character'
                : store.session.page === page
            const item = () => embed ? store.characterOf(store.session.sheet.characterId) : current(page)
            const stepFields = () => form.fields().filter(field => field.closest('[data-body]'))
            const enterStep = () => { const fields = stepFields(); (fields.find(field => field.hasAttribute('data-primary')) ?? fields[0] ?? el).focus() }
            NB.zone(embed ? {
                name, title: '캐릭터 편집', page: 'images', el: () => el,
                focus() { store.flush(); draw(); enterStep() },
                rest() { if (lastField?.isConnected && lastField.offsetParent !== null) lastField.focus({ preventScroll: true }); else enterStep() },
            } : {
                name, title: '편집', letter: 'C', page, el: () => el,
                focus() { store.flush(); draw(); enterStep() },
                rest() { if (lastField?.isConnected && lastField.offsetParent !== null) lastField.focus({ preventScroll: true }); else enterStep() },
                leave: NB.floating(el, listZone),
            })
            const order = kind === 'character' ? NB.orderList({
                name: `${slot}-order`, kind: 'character', id: () => item()?.id ?? '', zone: name,
                onEdit: row => { if (row.kind !== 'self') return false; $('[data-f="prompt"]', el)?.focus(); return true },
            }) : null
            const form = NB.form(el, {
                read: key => { const now = item(); return !now ? '' : key === 'precise' ? (now.precise ? 'on' : 'off') : key === 'refType' ? now.refType ?? 'both' : key === 'preciseStrength' || key === 'fidelity' ? now[key] ?? 0.6 : now[key] ?? '' },
                write(key, value, typing) {
                    const now = item()
                    if (!now) return
                    // 이름은 비워 둘 수 없으므로 빈 값은 적지 않는다(칸을 벗어나면 이전 이름이 다시 보인다).
                    if (key === 'name' && !String(value).trim()) return
                    store.patchItem(kind, now.id, { [key]: key === 'precise' ? value === 'on' : value }, typing)
                },
            })
            const tests = () => state.tests.get(item()?.id) ?? []
            const summary = (key, now) => ({
                prompt: () => {
                    if (kind !== 'character') return cut(now.prompt, 60) || '프롬프트 없음'
                    const assembled = store.characterText(now).prompt
                    return `${now.presetIds.length ? `프리셋 ${now.presetIds.length} · ` : ''}${cut(assembled, 50) || '프롬프트 없음'}`
                },
                uc: () => cut(kind === 'character' ? store.characterText(now).uc : now.uc, 60) || '없음',
                refs: () => now.precise ? `Precise Reference · 이미지 ${(now.refImages ?? []).length} · 강도 ${Number(now.preciseStrength ?? 0.6).toFixed(2)}` : '끔',
                test: () => tests().length ? `${tests().length}장${now.cover ? ' · 대표 이미지 지정됨' : ''}` : now.cover ? '대표 이미지 지정됨' : '아직 없음',
                used: () => {
                    const { scenes, characters } = store.usedIn(kind, now.id)
                    if (kind === 'preset') {
                        const names = [...scenes, ...characters].map(entry => entry.name)
                        if (!names.length) return '없음'
                        const counts = [scenes.length ? `씬 ${scenes.length}` : '', characters.length ? `캐릭터 ${characters.length}` : ''].filter(Boolean).join(' · ')
                        return `${counts} · ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` 외 ${names.length - 2}` : ''}`
                    }
                    return scenes.length ? `${scenes.slice(0, 2).map(entry => entry.name).join(' · ')}${scenes.length > 2 ? ` 외 ${scenes.length - 2}` : ''}` : '없음'
                },
            })[key]()
            const paintFinal = now => {
                if (kind !== 'character') return
                const rows = store.orderRows('character', now.id)
                const seg = (row, text) => `<span class="seg ${row.kind === 'preset' ? 'preset' : ''}">${row.kind === 'preset' ? `<b>${esc(row.name)}</b>` : ''}${esc(text)}</span>`
                const promptEl = $('[data-final="prompt"]', el)
                if (promptEl) promptEl.innerHTML = rows.filter(row => row.prompt.trim()).map(row => seg(row, row.prompt)).join('') || '<span class="none">비어 있음</span>'
                const ucEl = $('[data-final="uc"]', el)
                if (ucEl) ucEl.innerHTML = rows.filter(row => row.uc.trim()).map(row => seg(row, row.uc)).join('') || '<span class="none">없음</span>'
            }
            const bodies = {
                prompt: now => `${F.text('name', '이름')}
                    <div class="field"><span>폴더</span><button type="button" tabindex="0" data-tab data-do="lib-move" data-arg="${slot}:one">${icon('folder')}${esc(folderOf(now))}</button></div>
                    ${order ? `<div class="order-box">${order.html()}</div>` : ''}
                    ${F.area('prompt', kind === 'character' ? '캐릭터 프롬프트' : '프롬프트', { primary: true, placeholder: kind === 'preset' ? '씬에 연결하면 글로벌 베이스 뒤, 씬 프롬프트 앞에 붙어요' : '외모와 의상처럼 이 캐릭터를 늘 따라다니는 프롬프트' })}
                    ${kind === 'character' ? '<div class="field"><span>최종 프롬프트</span><p class="final" data-final="prompt" data-select></p></div>' : ''}`,
                uc: () => `${F.area('uc', 'UC', { primary: true, placeholder: `이 ${word}${kind === 'preset' ? '을' : '를'} 쓸 때만 더할 UC` })}
                    ${kind === 'character' ? '<div class="field"><span>최종 UC</span><p class="final" data-final="uc" data-select></p></div>' : ''}`,
                refs: now => `${F.choice('precise', 'Precise Reference', [['off', '끄기'], ['on', '켜기']])}
                    <div class="field"><span>레퍼런스 이미지<em class="scope">${(now.refImages ?? []).length}/${REF_MAX}</em></span><div class="ref-shots">${(now.refImages ?? []).map(shot =>
                        `<span class="ref-shot"><img src="${shot.src}" alt="${esc(shot.name)}" title="${esc(shot.name)}"><button type="button" tabindex="-1" class="icon-btn" data-do="lib-ref-drop" data-arg="${slot}:${shot.id}" data-keep-focus>${icon('close', '이 이미지 빼기')}</button></span>`).join('')}
                        <button type="button" tabindex="0" data-tab class="act dashed" data-do="lib-ref-add" data-arg="${slot}">${icon('plus')}이미지</button></div></div>
                    ${F.choice('refType', '참조 타입', REF_TYPES)}
                    <div class="pair">${F.number('preciseStrength', '강도', { min: 0, max: 1, inc: 0.05 })}${F.number('fidelity', '충실도', { min: 0, max: 1, inc: 0.05 })}</div>`,
                test: now => `<p class="note">글로벌 베이스와 이 캐릭터의 최종 프롬프트·레퍼런스만으로 한 장 뽑아 모습을 확인해요. 마음에 드는 장을 누르면 카드에 보이는 대표 이미지가 돼요.</p>
                    <button type="button" tabindex="0" data-tab data-primary class="primary" data-do="lib-test" data-arg="${slot}" ${view.testing ? 'aria-disabled="true"' : ''}>${view.testing ? '뽑는 중…' : '시험 생성'}<kbd>Enter</kbd></button>
                    ${tests().length ? `<div class="test-shots">${tests().map(result => `<button type="button" tabindex="0" data-tab data-do="lib-cover" data-arg="${slot}:${result.id}" ${now.cover === result.image ? 'data-current' : ''} aria-label="대표 이미지로 지정"><img src="${result.image}" alt=""></button>`).join('')}</div>` : ''}`,
                used: now => {
                    const { scenes, characters } = store.usedIn(kind, now.id)
                    if (!scenes.length && !characters.length) return `<p class="none">아직 이 ${word}${kind === 'preset' ? '을 쓰는 씬이나 캐릭터가' : '를 쓰는 씬이'} 없어요.</p>`
                    const sceneRows = scenes.length ? `${kind === 'preset' ? '<h4 class="used-head">씬</h4>' : ''}<div>${scenes.map(entry =>
                        `<button type="button" tabindex="0" data-tab class="pick-row" data-do="scene-open" data-arg="${entry.id}"><b>${esc(entry.name)}</b><small>${esc(entry.folder.split('/').at(-1))}</small></button>`).join('')}</div>` : ''
                    const charRows = characters.length ? `<h4 class="used-head">캐릭터</h4><div>${characters.map(entry =>
                        `<button type="button" tabindex="0" data-tab class="pick-row" data-do="character-open" data-arg="${entry.id}"><b>${esc(entry.name)}</b><small>${esc(folderOf(entry))}</small></button>`).join('')}</div>` : ''
                    return `<p class="note">${kind === 'preset' ? '누르면 그 씬이나 캐릭터의 편집이 열려요.' : '누르면 이미지 화면에서 그 씬의 편집이 열려요.'}</p>${sceneRows}${charRows}`
                },
            }
            let built = ''
            const draw = () => {
                if (!active()) return
                const now = item()
                if (embed && now && view.owner !== now.id) { view.owner = now.id; view.step = steps[0][0] }
                if (!now) {
                    built = ''
                    el.innerHTML = embed ? `<p class="side-none">캐릭터를 찾을 수 없어요</p>`
                        : `<div class="zone-head"><b>편집</b>${NB.zoneKey(name)}${NB.floatClose(listZone)}</div><p class="side-none">${word}${kind === 'preset' ? '을' : '를'} 고르면<br>여기에서 고쳐요</p>`
                    return
                }
                // 칸을 새로 만들어야 하는 것은 지금 펼친 단계의 구성이 바뀔 때뿐이다(다른 단계의 변화로 적던 글이 지워지지 않게).
                const shape = {
                    prompt: () => folderOf(now), uc: () => '', refs: () => (now.refImages ?? []).map(shot => shot.id).join(),
                    test: () => [tests().length, tests().findIndex(result => result.image === now.cover), Boolean(view.testing)].join(),
                    used: () => { const { scenes, characters } = store.usedIn(kind, now.id); return [...scenes, ...characters].map(entry => entry.id + entry.name).join() },
                }
                const signature = [now.id, view.step, shape[view.step]()].join('|')
                if (signature !== built) {
                    const inside = el.contains(document.activeElement) && document.activeElement !== el
                    const held = document.activeElement?.dataset?.f ?? document.activeElement?.dataset?.do ?? document.activeElement?.dataset?.order
                    built = signature
                    el.innerHTML = `${embed ? '' : `<div class="zone-head"><b>편집</b>${NB.zoneKey(name)}${NB.floatClose(listZone)}</div>
                        <div class="side-name"><b data-title></b><small>${word}</small></div>`}
                        <div class="lib-steps">${steps.map(([key, title], index) => `<section data-step="${key}" ${key === view.step ? 'data-current' : ''}>
                            <button type="button" class="line" tabindex="-1" data-do="lib-step" data-arg="${slot}:${key}"><i>${index + 1}</i><b>${title}</b><span data-summary="${key}"></span></button>
                            ${key === view.step ? `<div data-body>${bodies[key](now)}</div>` : ''}</section>`).join('')}</div>
                        ${embed ? '' : `<div class="side-foot"><div class="acts"><button type="button" tabindex="-1" class="act" data-do="lib-copy" data-arg="${page}:one" data-keep-focus>복제<kbd data-zone-only="${listZone}">Ctrl+D</kbd></button>
                            <button type="button" tabindex="-1" class="act danger" data-do="lib-remove" data-arg="${page}:one" data-keep-focus>삭제<kbd data-zone-only="${listZone}">Delete</kbd></button></div></div>`}`
                    // 새로 만든 칸에 값을 먼저 적은 뒤(포커스가 있는 칸은 다시 적지 않으므로), 잃은 포커스를 같은 칸(없으면 단계의 첫 칸)으로 돌려놓는다.
                    form.paint()
                    if (inside) ($(`[data-f="${held}"], [data-do="${held}"][data-tab], [data-order="${held}"]`, el) ?? stepFields()[0] ?? el).focus()
                }
                const title = $('[data-title]', el)
                if (title) title.textContent = now.name
                for (const span of $$('[data-summary]', el)) span.textContent = summary(span.dataset.summary, now)
                form.paint()
                order?.paint(el)
                paintFinal(now)
            }
            const setStep = key => { view.step = key; store.touch('lib'); store.flush(); enterStep() }
            const nextStep = () => { const index = steps.findIndex(([key]) => key === view.step); if (index < steps.length - 1) setStep(steps[index + 1][0]) }
            Object.assign(acts[slot] ??= {}, {
                step: key => { NB.go(name); setStep(key) },
                ...(embed ? { move() { const now = item(); if (now) askMove(kind, word, unit, [now.id], () => store.touch('lib')) } } : {}),
                async refAdd() {
                    const now = item()
                    if (!now || (now.refImages ?? []).length >= REF_MAX) { NB.toast(`레퍼런스 이미지는 ${REF_MAX}장까지예요`); return }
                    const picked = await NB.backend.pickImage()
                    if (!picked) return
                    const src = await NB.backend.thumb(picked.src)
                    store.patchItem(kind, now.id, { refImages: [...(now.refImages ?? []), { id: NB.uid('ref'), name: picked.name, src }], precise: true })
                },
                refDrop(id) { const now = item(); if (now) store.patchItem(kind, now.id, { refImages: (now.refImages ?? []).filter(shot => shot.id !== id) }) },
                test() {
                    const now = item()
                    if (!now || view.testing) return
                    const text = store.characterText(now)
                    if (!text.prompt.trim()) { NB.toast('프롬프트를 먼저 적어 주세요'); return }
                    const snapshot = { ...store.params(store.db.shared), folder: '', prompt: [store.db.base, text.prompt].filter(Boolean).join(', '), uc: [store.db.uc, text.uc].filter(Boolean).join(', '), characters: [{ ...NB.clone(now), ...text }] }
                    const request = view.testing = NB.backend.generate(snapshot, null)
                    store.touch('lib')
                    request.done.then(result => { state.tests.set(now.id, [result, ...(state.tests.get(now.id) ?? [])].slice(0, 8)) }, error => { if (error.message !== 'cancelled') NB.toast(`시험 생성 실패 · ${error.message}`) })
                        .finally(() => { if (view.testing === request) view.testing = null; store.touch('lib') })
                },
                cover(id) {
                    const now = item()
                    const result = tests().find(entry => entry.id === id)
                    if (!now || !result) return
                    store.patchItem(kind, now.id, { cover: now.cover === result.image ? '' : result.image })
                    NB.toast(now.cover ? `${now.name}의 대표 이미지로 지정했어요` : '대표 이미지를 뺐어요')
                },
            })
            el.addEventListener('focusin', event => { if (event.target.matches('[data-f], [data-tab], [data-tabstop]')) lastField = event.target })
            el.addEventListener('focusout', () => queueMicrotask(() => { if (active() && item()) form.paint() }))
            NB.formKeys(name, form, {
                back: embed ? () => NB.closeSheet() : listZone, backLabel: embed ? '생산으로 돌아가기' : '목록으로', enterLabel: '다음 단계',
                // 이름 칸의 Enter는 다음 칸으로, 그 밖의 글 칸과 조립 순서에서는 다음 단계로 넘어간다(줄바꿈은 Shift+Enter).
                enter: (field, move) => { if (field.dataset.f === 'name') move(1); else nextStep() },
            })
            NB.bind(name, [
                // 조립 순서 목록에 있는 동안은 목록 키가 안내 줄에 더해지므로 안내 항목만 뺀다(키는 그대로 통한다).
                { on: /^Alt\+[1-5]$/, caps: ['Alt+숫자'], label: '단계 바로 이동', when: () => !document.activeElement?.closest('[data-order]'), run: (event, key) => { const step = steps[+key.slice(-1) - 1]; if (!step) return false; setStep(step[0]) } },
                { on: /^Alt\+[1-5]$/, run: (event, key) => { const step = steps[+key.slice(-1) - 1]; if (!step) return false; setStep(step[0]) } },
            ])
            store.watch(embed ? ['data', 'typing', 'lib', 'page', 'sheet', 'select', 'trash'] : ['data', 'typing', 'lib', 'page', 'select', 'trash'], draw)
        },
    }
})(window.NB)
