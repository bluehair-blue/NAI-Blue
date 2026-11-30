// 생산 팝업: 이미지 화면의 폴더·갤러리 자리 위에 가운데 크게 뜨는 창(Alt+V, 같은 키와 Esc로 닫힘). 자리는 바탕/배치.css가 잡는다.
// 지금은 자리만 잡는 임시 블록이다. 생산 세팅(씬 목록 · 캐릭터 칩 격자 · 실행 규칙)과 진행 보기는 다음 작업에서 채운다.
;(NB => {
    NB.blocks.production = {
        mount(el) {
            const store = NB.store
            // 저장소에 생산 팝업 상태가 아직 없을 때만 쓰는 임시 상태(저장소 것이 생기면 그대로 지운다).
            store.session.production ??= { open: false, view: 'plan' }
            store.openProduction ??= () => { store.session.production.open = true; store.touch('production') }
            store.closeProduction ??= () => { store.session.production.open = false; store.touch('production') }
            let back = 'gallery'
            NB.zone({
                name: 'production', title: '생산', letter: 'V', el: () => el,
                focus() {
                    if (!store.session.production.open) { back = NB.currentZone(); store.openProduction() }
                    // 열린 상태로 그려진 뒤에야 포커스를 받을 수 있다.
                    store.flush()
                    el.focus()
                },
                leave: () => close(),
            })
            const close = () => {
                store.closeProduction()
                store.flush()
                if (!NB.go(back)) NB.goHome()
            }
            el.innerHTML = `<div class="prod-head"><span class="zone-head"><b>생산</b>${NB.zoneKey('production')}</span>
                <button type="button" tabindex="-1" class="act" data-do="production-close">닫기<kbd data-zone-only="production">Esc</kbd></button></div>
                <p class="prod-none none">여기에 생산 세팅이 들어와요</p>`
            const draw = topics => {
                // 갤러리·폴더·기록은 이 창에 가려지므로 그리로 옮기거나 다른 화면으로 가면 닫는다(기록 블록과 같은 규칙).
                if (store.session.production.open && (store.session.page !== 'images' || (topics.has('zone') && ['gallery', 'folders', 'history'].includes(NB.currentZone())))) {
                    store.closeProduction()
                    return
                }
                const { open } = store.session.production
                el.toggleAttribute('data-open', open)
                document.body.toggleAttribute('data-production-open', open)
            }
            NB.on('production-close', close)
            NB.bind('production', [{ on: 'Escape', caps: ['Esc'], label: '닫기', run: close }])
            store.watch(['production', 'page', 'zone'], draw)
        },
    }
})(window.NB)
