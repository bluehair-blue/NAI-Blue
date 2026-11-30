// 상단 내비게이션: 카테고리 화면 전환 탭과 오른쪽 끝(톱니바퀴 옆)의 Anlas 잔액 · Opus 사용 한도.
// 이 블록을 제거하면 화면 전환(Ctrl+1~7)이 빠진다. 대기열 시작·일시정지 키는 대기열 바(블록/대기열.js)가 맡는다.
;(NB => {
    const { $, icon } = NB
    const PAGES = [['images', '이미지'], ['presets', '프리셋'], ['characters', '캐릭터'], ['tools', '스마트 툴'], ['stylelab', '그림체 연구소'], ['data', '데이터'], ['settings', '설정', 'gear']]

    NB.blocks.nav = {
        mount(el) {
            const store = NB.store
            el.innerHTML = '<span class="nav-brand">NAI <span>Blue</span></span><nav class="nav-pages no-bar"></nav><div class="nav-wallet"></div>'
            const pages = $('.nav-pages', el)
            const wallet = $('.nav-wallet', el)
            const pageEl = $('[data-page]')

            const setPage = key => {
                store.closeSheet()
                store.setPage(key)
                // 페이지 전환 렌더링이 끝난 뒤 해당 화면 요소에 포커스를 이동한다.
                store.flush()
                if (!NB.goHome()) pageEl?.focus()
            }
            const drawPages = () => {
                const page = store.session.page
                document.body.dataset.page = page
                pages.innerHTML = PAGES.map(([key, label, glyph], index) =>
                    `<button type="button" tabindex="-1" data-do="page" data-arg="${key}" ${key === page ? 'data-current' : ''} ${glyph ? 'class="nav-util"' : ''}>${glyph ? icon(glyph, label) : label}<kbd>Ctrl+${index + 1}</kbd></button>`).join('')
                $('[data-current]', pages)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                const title = $('[data-page-title]')
                if (title) title.textContent = PAGES.find(([key]) => key === page)[1]
            }
            const drawWallet = () => {
                const { anlas, opus } = store.db.wallet ?? { anlas: 10000, opus: 100 }
                wallet.textContent = `Anlas ${NB.count(anlas)} · Opus ${opus}%`
            }

            NB.on('page', setPage)
            // 다른 화면(프리셋·캐릭터의 '쓰는 씬')에서 씬을 고르면 이미지 화면으로 건너가 그 씬의 편집 시트를 연다.
            NB.on('scene-open', id => {
                if (store.session.page === 'images' && store.session.production.open) {
                    store.editScene(id, 'production'); store.flush(); NB.go('editor'); return
                }
                setPage('images'); store.selectScene(id); store.flush(); NB.go('editor')
            })
            NB.bind('*', [{ on: /^Ctrl\+[1-7]$/, run: (event, key) => setPage(PAGES[+key.slice(-1) - 1][0]) }])
            // 브라우저가 Ctrl+숫자를 가로채므로, 숫자 입력을 쓰지 않는 블록(갤러리, 그 밖의 화면에서 NB.digitFree에 올린 블록)에서는 숫자 키만 눌러도 전환된다.
            NB.bind('*', [{ on: /^[1-7]$/, when: () => ['gallery', ...NB.digitFree].includes(NB.currentZone()) && !document.activeElement?.matches('input, textarea'), run: (event, key) => setPage(PAGES[+key - 1][0]) }])
            store.watch(['page'], drawPages)
            store.watch(['wallet'], drawWallet)
        },
    }
})(window.NB)
