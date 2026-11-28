// 위쪽 내비: 다른 기능 화면으로 가는 줄과, 오른쪽 끝에 늘 보이는 대기열 상태. 상태 글자를 누르면 대기열을 크게 보는 생산 화면으로 간다.
// 이 블록을 빼면 화면 전환과 대기열 시작·멈춤 키(Ctrl+Enter, Ctrl+.)가 함께 빠진다.
;(NB => {
    const { $, icon } = NB
    const PAGES = [['images', '이미지'], ['production', '생산'], ['presets', '프리셋'], ['characters', '캐릭터'], ['tools', '스마트 툴'], ['stylelab', '그림체 연구소'], ['data', '데이터'], ['settings', '설정', 'gear']]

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
            // 아이콘만 두면 지금 상태로 읽히므로 키 표시와 한 버튼으로 묶어 누르는 것임을 보인다.
            const queueButton = (glyph, label, key) => `<button type="button" tabindex="-1" class="q-act" data-do="queue-go" data-keep-focus>${icon(glyph, label)}<kbd>${key}</kbd></button>`
            const drawQueue = () => {
                const { running } = store.session.queue
                const stats = store.queueStats()
                const waiting = store.waiting().length
                const errors = stats.errors ? ` · 오류 ${stats.errors}` : ''
                const label = text => `<button type="button" tabindex="-1" class="q-label" data-do="page" data-arg="production"><b>${text}</b></button>`
                status.innerHTML = running ? `${label(`생산 ${NB.count(stats.done)}/${NB.count(stats.total)}${errors}`)}${queueButton('stop', '멈춤', 'Ctrl+.')}`
                    : waiting ? `${label(`대기열 ${NB.count(waiting)}작업 · ${NB.count(stats.left)}장${errors}`)}${queueButton('play', '시작', 'Ctrl+Enter')}`
                    : stats.errors ? label(`오류 ${stats.errors}작업`)
                    : '대기열 비어 있음'
                status.toggleAttribute('data-on', running || waiting > 0)
            }

            NB.on('page', setPage)
            NB.on('queue-go', () => { if (!store.stopQueue()) store.startQueue() })
            NB.bind('*', [
                { on: /^Ctrl\+[1-8]$/, run: (event, key) => setPage(PAGES[+key.slice(-1) - 1][0]) },
                { on: 'Ctrl+.', run: () => { if (!store.stopQueue()) NB.toast('도는 대기열이 없어요') } },
                { on: 'Ctrl+Enter', run: () => store.startQueue() },
            ])
            // 브라우저가 Ctrl+숫자를 가져가므로, 숫자를 적지 않는 자리(갤러리, 빈 화면, 생산의 진행)에서는 숫자만 눌러도 화면이 바뀐다.
            NB.bind(['gallery', 'page', 'monitor'], [{ on: /^[1-8]$/, when: () => !document.activeElement?.matches('input, textarea'), run: (event, key) => setPage(PAGES[+key - 1][0]) }])
            store.watch(['page'], drawPages)
            store.watch(['queue', 'results'], drawQueue)
        },
    }
})(window.NB)
