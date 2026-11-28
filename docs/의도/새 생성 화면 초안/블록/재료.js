// 재료 블록: 생산 표의 열이 될 캐릭터와 행이 될 씬을 선택한다. 선택하면 교차 셀에 작업이 채워지고, 해제하면 미시작 작업이 제거된다(상태.js의 togglePlan).
// 기본 채움 장수는 상단의 '선택 시 N장씩' 설정을 따르며(편집 5단계 장수와 공유), 재료 블록에서 숫자 키로 바로 변경할 수 있다.
// 캐릭터와 씬 자체의 생성·편집은 이미지 화면과 편집 시트에서 담당한다.
;(NB => {
    const { $, esc, icon } = NB

    NB.blocks.mats = {
        mount(el) {
            const store = NB.store
            let cursor = ''     // 'character:id' 또는 'scene:id'
            let query = ''
            NB.zone({
                name: 'mats', title: '재료', letter: 'A', page: 'production', el: () => el,
                focus() { list.focus(); store.touch('mats') },
                // 좁은 창에서 표 위에 오버레이로 열려 있을 때 Alt+A를 다시 누르면 닫힌다.
                leave: () => getComputedStyle(el).position === 'fixed' ? NB.go('jobs') : false,
            })
            el.innerHTML = `<div class="zone-head"><b>재료</b>${NB.zoneKey('mats')}
                    <label class="mats-count">선택 시<input data-count inputmode="numeric" spellcheck="false" aria-label="선택 시 기본 생성 장수">장씩</label><button type="button" tabindex="-1" class="icon-btn float-close" data-do="go" data-arg="jobs">${icon('close', '닫고 작업 표로 돌아가기')}</button></div>
                <label class="mats-find">${icon('search')}<input data-find placeholder="캐릭터·씬 검색" spellcheck="false" aria-label="캐릭터·씬 검색">
                    <button type="button" tabindex="-1" class="icon-btn" data-do="mats-clear" data-keep-focus hidden>${icon('close', '검색어 지우기')}</button><kbd data-zone-only="mats">/</kbd></label>
                <div class="mats-list" tabindex="-1"></div>`
            const search = $('[data-find]', el)
            const count = $('[data-count]', el)
            const list = $('.mats-list', el)

            /** Flat rows in display order; `group` is the folder heading a scene row sits under. */
            const rows = () => {
                const needle = query.trim().toLowerCase()
                const hit = entry => !needle || entry.name.toLowerCase().includes(needle)
                const scenes = [...store.db.scenes].sort((a, b) => a.folder.localeCompare(b.folder))
                return [
                    ...store.db.characters.filter(hit).map(item => ({ kind: 'character', item, key: `character:${item.id}` })),
                    ...scenes.filter(hit).map(item => ({ kind: 'scene', item, key: `scene:${item.id}`, group: item.folder.split('/').at(-1) })),
                ]
            }
            const chosen = row => store.db.plan[row.kind === 'scene' ? 'sceneIds' : 'characterIds'].includes(row.item.id)
            const draw = () => {
                if (store.session.page !== 'production') return
                const all = rows()
                if (!all.some(row => row.key === cursor)) cursor = all[0]?.key ?? ''
                if (document.activeElement !== count) count.value = store.db.count
                const focused = document.activeElement === list
                const pictures = new Map()
                for (const job of store.session.queue.items) for (const key of [`scene:${job.sceneId}`, `character:${job.characterId}`]) pictures.set(key, (pictures.get(key) ?? 0) + job.count)
                const head = (number, title, kind) => {
                    const total = all.filter(row => row.kind === kind)
                    return `<h3><i>${number}</i>${title}<span class="meta">${total.filter(chosen).length}/${total.length}</span></h3>`
                }
                let group = null
                $('[data-do="mats-clear"]', el).hidden = !query
                list.innerHTML = all.length ? all.map((row, index) => {
                    const before = index === 0 || all[index - 1].kind !== row.kind ? head(row.kind === 'character' ? 1 : 2, row.kind === 'character' ? '캐릭터' : '씬', row.kind) : ''
                    const folder = row.kind === 'scene' && row.group !== group ? `<h4>${esc(group = row.group)}</h4>` : ''
                    const sub = row.kind === 'scene'
                        ? [...store.presetsOf(row.item), ...store.charactersOf(row.item)].map(entry => entry.name).join(' · ')
                        : row.item.precise ? 'Precise Reference' : ''
                    const made = pictures.get(row.key)
                    return `${before}${folder}<div class="mat" data-do="mat" data-arg="${row.key}" ${chosen(row) ? 'data-on' : ''} ${focused && row.key === cursor ? 'data-cursor' : ''}>
                        <i class="mat-check">${chosen(row) ? icon('check') : ''}</i><b>${esc(row.item.name)}</b><small>${esc(sub)}</small>${made ? `<span class="meta">${NB.count(made)}장</span>` : ''}</div>`
                }).join('') : '<p class="none mats-empty">일치하는 항목이 없어요</p>'
                $('[data-cursor]', list)?.scrollIntoView({ block: 'nearest' })
            }
            const step = direction => {
                if (typing()) { list.focus(); store.touch('mats'); return }
                const all = rows()
                cursor = all[NB.clamp(all.findIndex(row => row.key === cursor) + direction, 0, all.length - 1)]?.key ?? ''
                store.touch('mats')
            }
            const toggle = key => {
                const [kind, id] = key.split(':')
                cursor = key
                store.togglePlan(kind, id)
                store.touch('mats', 'factory')
            }
            // 캐릭터 섹션과 씬 섹션 사이를 전환한다.
            const jump = () => {
                const all = rows()
                const here = all.find(row => row.key === cursor)?.kind
                cursor = (all.find(row => row.kind !== here) ?? all[0])?.key ?? ''
                store.touch('mats')
            }
            const typing = () => document.activeElement === search || document.activeElement === count
            const setCount = value => store.write('count', NB.clamp(Math.round(Number(value)) || 1, 1, 9999))
            // 0.9초 내에 숫자를 연속 입력하면 다자리 정수로 처리한다(작업 표와 동일).
            let typed = ''
            let typedAt = 0
            const digit = key => {
                const now = Date.now()
                typed = now - typedAt < 900 ? (typed + key).slice(-4) : key
                typedAt = now
                setCount(typed)
            }

            search.addEventListener('input', () => { query = search.value; store.touch('mats') })
            count.addEventListener('input', () => setCount(count.value))
            count.addEventListener('blur', () => store.touch('mats'))
            NB.on('mat', toggle)
            NB.on('mats-clear', () => { query = search.value = ''; store.touch('mats') })
            NB.bind('mats', [
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '이동', run: (event, key) => step(key === 'ArrowDown' ? 1 : -1) },
                { on: 'Space', label: '선택·해제', run: () => { if (typing() || !cursor) return false; toggle(cursor) } },
                { on: /^\d$/, caps: ['숫자'], label: '기본 장수 입력', run: (event, key) => { if (typing()) return false; digit(key) } },
                { on: 'Tab', label: '캐릭터 ↔ 씬', run: () => { if (typing()) { list.focus(); store.touch('mats') } else jump() } },
                { on: '/', label: '검색', run: () => { if (typing()) return false; search.focus(); search.select() } },
                { on: 'Enter', label: '작업 표로', run: () => { NB.go('jobs') } },
                { on: 'Escape', run: () => {
                    if (!query) return NB.go('jobs')
                    query = search.value = ''
                    list.focus()
                    store.touch('mats')
                } },
            ])
            store.watch(['data', 'queue', 'zone', 'mats', 'page'], draw)
        },
    }
})(window.NB)
