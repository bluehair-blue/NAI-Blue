// 폴더 트리: 씬이 놓인 로컬 폴더를 접고 펼치고 찾는다. 디스크 전체가 아니라 씬이 있는 폴더와 그 조상만 줄이 된다.
// 줄을 옮기는 동안에는 갤러리가 바뀌지 않고, Enter나 누르기로 고를 때 바뀐다(큰 폴더를 스치기만 해도 불러오지 않게).
// 이 블록을 빼도 갤러리의 PgUp·PgDn으로 폴더를 넘길 수 있다.
// 포인터: 줄을 누르면 그 폴더를 고르고, 화살표를 누르거나 줄을 두 번 누르면 접고 펼친다.
;(NB => {
    const { $, esc, icon } = NB

    NB.blocks.folders = {
        mount(el) {
            const store = NB.store
            let cursor = ''
            let query = ''
            NB.zone({
                name: 'folders', title: '폴더', letter: 'A', el: () => el,
                focus() {
                    cursor = nearestRow(store.db.folder)
                    tree.focus()
                    redraw()
                },
                // 좁은 창에서 갤러리 위에 겹쳐 떠 있을 때 Alt+A를 또 누르면 닫힌다. 늘 보이는 넓은 창에서는 닫을 것이 없다.
                leave: () => getComputedStyle(el).position === 'fixed' ? NB.go('gallery') : false,
            })
            el.innerHTML = `
                <div class="zone-head"><b>폴더</b>${NB.zoneKey('folders')}
                    <button type="button" tabindex="-1" class="act dashed tree-add" data-do="folder-add">${icon('plus')}폴더 추가<kbd data-zone-only="folders">Alt+N</kbd></button>
                    <button type="button" tabindex="-1" class="icon-btn tree-close" data-do="go" data-arg="gallery">${icon('close', '폴더 트리 닫기')}</button></div>
                <label class="tree-search">${icon('search')}<input placeholder="폴더 찾기" spellcheck="false" aria-label="폴더 찾기">
                    <button type="button" tabindex="-1" class="icon-btn tree-clear" data-do="folder-clear" data-keep-focus hidden>${icon('close', '찾는 말 지우기')}</button><kbd>/</kbd></label>
                <div class="tree" tabindex="0" role="tree" aria-label="폴더"></div>
                <div class="tree-foot"><div class="switch" data-tree-root></div></div>`
            const tree = $('.tree', el)
            const search = $('input', el)
            const rootSwitch = $('[data-tree-root]', el)
            const clear = $('.tree-clear', el)

            const rows = () => store.folderRows(query)
            // 커서와 찾는 말은 이 블록만의 상태다. 바뀌면 자기 주제를 알려, 같은 순간의 다른 변경과 한 번에 그려지게 한다.
            const redraw = () => store.touch('tree')
            const nearestRow = path => {
                const list = rows()
                return (list.find(row => row.path === path) ?? list.findLast(row => store.under(path, row.path)) ?? list[0])?.path ?? ''
            }
            const mark = name => {
                const at = query ? name.toLowerCase().indexOf(query.trim().toLowerCase()) : -1
                return at < 0 ? esc(name) : `${esc(name.slice(0, at))}<mark>${esc(name.slice(at, at + query.trim().length))}</mark>${esc(name.slice(at + query.trim().length))}`
            }
            // 외길로 합친 줄이 길면 가운데를 줄이고 끝 폴더 이름을 남긴다. 찾는 중에는 맞은 이름이 보이도록 줄이지 않는다.
            const label = row => {
                const names = row.names.length > 2 && !query ? [row.names[0], '…', row.names.at(-1)] : row.names
                return names.map(name => name === '…' ? '…' : mark(name)).join('<em>›</em>')
            }
            const draw = () => {
                const list = rows()
                const focused = el.contains(document.activeElement)
                if (!list.some(row => row.path === cursor)) cursor = nearestRow(cursor || store.db.folder)
                tree.innerHTML = list.map(row => {
                    const here = row.path === store.db.folder
                    const inside = !here && store.under(store.db.folder, row.path)
                    return `<div class="tree-row" role="treeitem" data-do="folder" ${row.branch && !query ? 'data-dbl="folder-twist"' : ''} data-arg="${esc(row.path)}" style="--depth:${row.depth}" title="${esc(row.path.replaceAll('/', '\\'))}"
                        ${row.depth === 0 ? 'data-root' : ''} ${here ? 'data-current' : ''} ${inside ? 'data-inside' : ''} ${focused && row.path === cursor ? 'data-cursor' : ''}>
                        ${row.branch ? `<button type="button" tabindex="-1" class="tree-twist" data-do="folder-twist" data-arg="${esc(row.path)}" data-keep-focus ${row.open ? 'data-open' : ''} aria-label="${row.open ? '접기' : '펼치기'}">${icon('chevron')}</button>` : '<i class="tree-twist"></i>'}
                        ${icon(row.drive ? 'drive' : 'folder')}<span class="tree-name">${label(row)}${row.hint ? `<small>${esc(row.hint)}</small>` : ''}</span>
                        <i class="tree-count">${row.total || ''}</i></div>`
                }).join('') || '<p class="none tree-empty">맞는 폴더 없음</p>'
                $('[data-cursor]', tree)?.scrollIntoView({ block: 'nearest' })
                clear.hidden = !query
                rootSwitch.innerHTML = [['drive', '드라이브부터'], ['parent', '생성한 폴더부터']].map(([key, text]) =>
                    `<button type="button" tabindex="-1" data-do="tree-root" data-arg="${key}" data-keep-focus ${store.db.treeRoot === key ? 'data-current' : ''}>${text}</button>`).join('') + `${icon('swap')}<kbd data-zone-only="folders">V</kbd>`
            }
            const step = direction => {
                const list = rows()
                const index = list.findIndex(row => row.path === cursor)
                cursor = list[NB.clamp(index + direction, 0, list.length - 1)]?.path ?? ''
                redraw()
            }
            /** ← closes an open row or climbs to its parent; → opens a closed row or steps into its first child. */
            const fold = open => {
                if (document.activeElement === search) return false
                const list = rows()
                const index = list.findIndex(row => row.path === cursor)
                const row = list[index]
                if (!row) return
                // 찾는 중에는 맞는 줄이 모두 펼쳐져 있으므로 접고 펼칠 것이 없다. 안으로 들어가거나 위로 올라가기만 한다.
                if (row.branch && row.open !== open && !query) store.toggleFolder(row.path, open)
                else if (open && row.branch && row.open) cursor = list[index + 1].path
                else if (!open) cursor = list.slice(0, index).findLast(other => other.depth < row.depth)?.path ?? cursor
                redraw()
            }
            const choose = path => {
                if (!path) return
                query = search.value = ''
                store.selectFolder(path)
                NB.go('gallery')
            }
            const addFolder = async () => {
                const picked = await NB.backend.pickFolder(store.db.folder)
                if (picked === null) return
                const path = store.addFolder(picked)
                if (!path) { NB.toast('드라이브부터 적어 주세요 (예: E:\\그림)'); return }
                cursor = path
                NB.toast(`폴더 추가 · ${path.replaceAll('/', '\\')}`)
                redraw()
            }

            search.addEventListener('input', () => {
                query = search.value
                cursor = rows().find(row => row.hit)?.path ?? cursor
                redraw()
            })
            NB.on('folder', choose)
            NB.on('folder-twist', path => store.toggleFolder(path))
            NB.on('folder-add', addFolder)
            NB.on('folder-clear', () => { query = search.value = ''; redraw() })
            NB.on('tree-root', root => store.setTreeRoot(root))
            NB.bind('folders', [
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '옮기기', run: (event, key) => step(key === 'ArrowDown' ? 1 : -1) },
                { on: 'ArrowRight', caps: ['← →'], label: '접기·펼치기', run: () => fold(true) },
                { on: 'ArrowLeft', run: () => fold(false) },
                { on: 'Enter', label: '고르고 갤러리로', run: () => choose(cursor) },
                { on: '/', label: '찾기', run: () => { if (document.activeElement === search) return false; search.focus(); search.select() } },
                { on: 'Alt+N', run: addFolder },
                { on: 'V', run: () => { if (document.activeElement === search) return false; store.setTreeRoot(store.db.treeRoot === 'drive' ? 'parent' : 'drive') } },
                { on: 'Escape', caps: ['Esc'], label: '갤러리로', run: () => {
                    if (!query) return NB.go('gallery')
                    query = search.value = ''
                    tree.focus()
                    redraw()
                } },
            ])
            store.watch(['folders', 'select', 'view', 'zone', 'tree'], draw)
        },
    }
})(window.NB)
