// 위쪽 내비: 다른 기능 화면으로 가는 줄과, 오른쪽 끝에 늘 보이는 대기열 상태.
// 이 블록을 빼면 화면 전환과 대기열 시작·멈춤 키(Ctrl+Enter, Ctrl+.)가 함께 빠진다.
;(NB => {
    const { $, icon } = NB
    const PAGES = [['images', '이미지'], ['presets', '프리셋'], ['characters', '캐릭터'], ['tools', '스마트 툴'], ['stylelab', '그림체 연구소'], ['data', '데이터'], ['settings', '설정', 'gear']]

    NB.blocks.nav = {
        mount(el) {
            const store = NB.store
            el.innerHTML = '<span class="nav-brand">NAI <span>Blue</span></span><nav class="nav-pages no-bar"></nav><div class="nav-queue"></div>'
            const pages = $('.nav-pages', el)
            const status = $('.nav-queue', el)
            const pageEl = $('[data-page]')

            const setPage = key => {
                store.closeSheet()
                store.setPage(key)
                // 화면이 바뀐 뒤에야 그 화면의 요소가 포커스를 받을 수 있다.
                store.flush()
                if (key === 'images') NB.go('gallery'); else pageEl?.focus()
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
            // 아이콘만 두면 지금 상태로 읽히므로 키 표시와 한 버튼으로 묶어 누르는 것임을 보인다.
            const queueButton = (glyph, label, key) => `<button type="button" tabindex="-1" class="q-act" data-do="queue-go" data-keep-focus>${icon(glyph, label)}<kbd>${key}</kbd></button>`
            const drawQueue = () => {
                const { items, running } = store.session.queue
                // 상태 글자를 누르면 대기열 줄로 간다.
                const label = text => `<button type="button" tabindex="-1" class="q-label" data-do="go" data-arg="tray"><b>${text}</b></button>`
                status.innerHTML = running ? `${label(`생산 ${store.queueDone()}/${store.queueTotal()}`)}${queueButton('stop', '멈춤', 'Ctrl+.')}`
                    : items.length ? `${label(`대기열 ${store.waiting().length}씬 · ${store.queueTotal() - store.queueDone()}장`)}${queueButton('play', '시작', 'Ctrl+Enter')}`
                    : '대기열 비어 있음'
                status.toggleAttribute('data-on', items.length > 0)
            }

            NB.on('page', setPage)
            NB.on('queue-go', () => { if (!store.stopQueue()) store.startQueue() })
            NB.bind('*', [
                { on: /^Ctrl\+[1-7]$/, run: (event, key) => setPage(PAGES[+key.slice(-1) - 1][0]) },
                { on: 'Ctrl+.', run: () => { if (!store.stopQueue()) NB.toast('도는 대기열이 없어요') } },
                { on: 'Ctrl+Enter', run: () => store.startQueue() },
            ])
            // 브라우저가 Ctrl+숫자를 가져가므로 갤러리와 빈 화면에서는 숫자만 눌러도 화면이 바뀐다.
            NB.bind(['gallery', 'page'], [{ on: /^[1-7]$/, run: (event, key) => setPage(PAGES[+key - 1][0]) }])
            store.watch(['page'], drawPages)
            store.watch(['queue', 'results'], drawQueue)
        },
    }
})(window.NB)
