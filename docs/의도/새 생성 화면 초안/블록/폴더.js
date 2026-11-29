// 폴더 트리: 씬이 저장된 로컬 폴더를 접고 펼치고 검색한다. 디스크 전체가 아니라 씬이 있는 폴더와 그 상위 폴더만 표시한다.
// 키보드 커서 이동 중에는 갤러리를 바꾸지 않고, Enter나 클릭으로 확정할 때 전환한다(큰 폴더를 지나치며 불필요하게 로딩하지 않도록).
// 이 블록을 빼도 갤러리의 PgUp·PgDn으로 폴더를 전환할 수 있다.
// 마우스: 항목 클릭으로 폴더 선택, 화살표 클릭 또는 항목 더블클릭으로 접기·펼치기.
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
                // 좁은 창에서 오버레이로 열려 있을 때 Alt+A를 다시 누르면 닫힌다. 상시 표시되는 넓은 창에서는 동작하지 않는다.
                leave: () => getComputedStyle(el).position === 'fixed' ? NB.go('gallery') : false,
            })
            el.innerHTML = `
                <div class="zone-head"><b>폴더</b>${NB.zoneKey('folders')}
                    <button type="button" tabindex="-1" class="act dashed tree-add" data-do="folder-add">${icon('plus')}폴더 추가<kbd data-zone-only="folders">Alt+N</kbd></button>
                    <button type="button" tabindex="-1" class="icon-btn tree-close" data-do="go" data-arg="gallery">${icon('close', '폴더 트리 닫기')}</button></div>
                <label class="tree-search">${icon('search')}<input placeholder="폴더 검색" spellcheck="false" aria-label="폴더 검색">
                    <button type="button" tabindex="-1" class="icon-btn tree-clear" data-do="folder-clear" data-keep-focus hidden>${icon('close', '검색어 지우기')}</button><kbd data-zone-only="folders">/</kbd></label>
                <div class="tree" tabindex="0" role="tree" aria-label="폴더"></div>
                <div class="tree-foot"><div class="switch" data-tree-root></div></div>`
            const tree = $('.tree', el)
            const search = $('input', el)
            const rootSwitch = $('[data-tree-root]', el)
            const clear = $('.tree-clear', el)

            const rows = () => store.folderRows(query)
            // 커서와 검색어는 이 블록 내부 상태이므로 자체 토픽(`tree`)으로 알림을 모아 한 번에 렌더링한다.
            const redraw = () => store.touch('tree')
            const nearestRow = path => {
                const list = rows()
                return (list.find(row => row.path === path) ?? list.findLast(row => store.under(path, row.path)) ?? list[0])?.path ?? ''
            }
            const mark = name => {
                const at = query ? name.toLowerCase().indexOf(query.trim().toLowerCase()) : -1
                return at < 0 ? esc(name) : `${esc(name.slice(0, at))}<mark>${esc(name.slice(at, at + query.trim().length))}</mark>${esc(name.slice(at + query.trim().length))}`
            }
            // 단일 경로로 병합된 폴더명이 길면 가운데를 생략하고 끝 폴더명을 남긴다. 검색 중에는 일치 텍스트가 보이도록 생략하지 않는다.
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
                }).join('') || '<p class="none tree-empty">일치하는 폴더 없음</p>'
                $('[data-cursor]', tree)?.scrollIntoView({ block: 'nearest' })
                clear.hidden = !query
                rootSwitch.innerHTML = [['drive', '드라이브부터'], ['parent', '작업 폴더부터']].map(([key, text]) =>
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
                // 검색 중에는 일치 경로가 이미 모두 펼쳐져 있으므로 접기·펼치기 대신 계층 이동만 수행한다.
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
                if (!path) { NB.toast('드라이브 문자부터 입력해 주세요 (예: E:\\그림)'); return }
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
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이동', run: (event, key) => step(key === 'ArrowDown' ? 1 : -1) },
                { on: 'ArrowRight', caps: ['← →'], label: '접기·펼치기', run: () => fold(true) },
                { on: 'ArrowLeft', run: () => fold(false) },
                { on: 'Enter', label: '선택 후 갤러리로', run: () => choose(cursor) },
                { on: '/', label: '검색', run: () => { if (document.activeElement === search) return false; search.focus(); search.select() } },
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
