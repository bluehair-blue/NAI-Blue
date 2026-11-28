// 상단 내비게이션: 카테고리 화면 전환 탭과 우측 끝의 대기열 상태 표시. 상태 영역을 클릭하면 생산 화면으로 이동한다.
// 이 블록을 제거하면 화면 전환과 대기열 시작·일시정지 단축키(Ctrl+Enter, Ctrl+.)가 함께 빠진다.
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
            // 아이콘만 두면 단순 상태 표시로 오인되므로 단축키 배지와 한 버튼으로 묶어 실행 트리거임을 드러낸다.
            const queueButton = (glyph, label, key) => `<button type="button" tabindex="-1" class="q-act" data-do="queue-go" data-keep-focus>${icon(glyph, label)}<kbd>${key}</kbd></button>`
            const drawQueue = () => {
                const { running } = store.session.queue
                const stats = store.queueStats()
                const waiting = store.waiting().length
                const errors = stats.errors ? ` · 오류 ${stats.errors}` : ''
                const label = text => `<button type="button" tabindex="-1" class="q-label" data-do="page" data-arg="production"><b>${text}</b></button>`
                status.innerHTML = running ? `${label(`생산 ${NB.count(stats.done)}/${NB.count(stats.total)}${errors}`)}${queueButton('stop', '일시정지', 'Ctrl+.')}`
                    : waiting ? `${label(`대기열 ${NB.count(waiting)}건 · ${NB.count(stats.left)}장${errors}`)}${queueButton('play', '시작', 'Ctrl+Enter')}`
                    : stats.errors ? label(`오류 ${stats.errors}건`)
                    : '대기열 비어 있음'
                status.toggleAttribute('data-on', running || waiting > 0)
            }

            NB.on('page', setPage)
            // 다른 화면(프리셋·캐릭터의 '쓰는 씬')에서 씬을 고르면 이미지 화면으로 건너가 그 씬의 편집 시트를 연다.
            NB.on('scene-open', id => { setPage('images'); store.selectScene(id); store.flush(); NB.go('editor') })
            NB.on('queue-go', () => { if (!store.stopQueue()) store.startQueue() })
            NB.bind('*', [
                { on: /^Ctrl\+[1-8]$/, run: (event, key) => setPage(PAGES[+key.slice(-1) - 1][0]) },
                { on: 'Ctrl+.', run: () => { if (!store.stopQueue()) NB.toast('실행 중인 대기열이 없어요') } },
                { on: 'Ctrl+Enter', run: () => store.startQueue() },
            ])
            // 브라우저가 Ctrl+숫자를 가로채므로, 숫자 입력을 쓰지 않는 블록(갤러리, 진행, 그 밖의 화면에서 NB.digitFree에 올린 블록)에서는 숫자 키만 눌러도 전환된다.
            NB.bind('*', [{ on: /^[1-8]$/, when: () => ['gallery', 'monitor', ...NB.digitFree].includes(NB.currentZone()) && !document.activeElement?.matches('input, textarea'), run: (event, key) => setPage(PAGES[+key - 1][0]) }])
            store.watch(['page'], drawPages)
            store.watch(['queue', 'results'], drawQueue)
        },
    }
})(window.NB)
