// 앱 초기화: 저장된 데이터를 불러오고, HTML에 마운트 지점이 있는 블록만 연결한 뒤 키보드·포인터 입력과 경계선 리사이즈를 시작한다.
// 특정 블록을 빼려면 HTML에서 해당 data-block 요소와 스크립트·스타일 태그를 제거한다.
;(NB => {
    NB.start = async () => {
        NB.store.onNotice = NB.toast
        await NB.store.load()
        for (const el of NB.$$('[data-block]')) NB.blocks[el.dataset.block]?.mount(el)
        NB.startInput()
        NB.startSplits()
        NB.store.touch('data', 'select', 'view', 'queue', 'results', 'sheet', 'history', 'layout', 'step', 'page', 'zone', 'production', 'wallet', 'trash')
        NB.store.flush()
        NB.go('gallery')
    }
})(window.NB)
