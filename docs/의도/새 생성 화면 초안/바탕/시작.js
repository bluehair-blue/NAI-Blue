// 화면을 켠다: 저장된 것을 불러오고, HTML에 자리가 있는 블록만 붙인 뒤, 키와 누르기를 받기 시작한다.
// 블록을 빼려면 HTML에서 그 자리(data-block)와 스크립트·스타일 줄을 지우면 된다.
;(NB => {
    NB.start = async () => {
        NB.store.onNotice = NB.toast
        await NB.store.load()
        for (const el of NB.$$('[data-block]')) NB.blocks[el.dataset.block]?.mount(el)
        NB.startInput()
        NB.startSplits()
        NB.store.touch('data', 'select', 'view', 'queue', 'results', 'sheet', 'history', 'layout', 'step', 'page', 'zone', 'factory', 'mats')
        NB.store.flush()
        NB.go('gallery')
    }
})(window.NB)
