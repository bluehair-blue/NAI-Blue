// 편집 시트의 틀: 갤러리가 보이는 채로 오른쪽에서 나온다. 머리줄(씬 이름, 이 씬의 결과)과 열고 닫기를 맡고,
// 안의 조합 블록과 편집 블록은 각자 파일이 그린다. 낮은 창에서는 한 블록씩 보이고 조합은 칩 한 줄로 접힌다.
;(NB => {
    const { $, esc } = NB

    NB.blocks.sheet = {
        mount(el) {
            const store = NB.store
            const head = $('[data-sheet-head]', el)
            const links = $('[data-sheet-links]', el)

            /** Closing always lands on the gallery, where the scene that was open stays selected. */
            NB.closeSheet = () => { store.closeSheet(); NB.go('gallery') }
            const draw = () => {
                const { open, view } = store.session.sheet
                el.toggleAttribute('data-open', open)
                el.dataset.view = view
                document.body.toggleAttribute('data-sheet-open', open)
                if (!open) return
                const entry = store.scene()
                const shots = store.sceneResults()
                head.innerHTML = `<small>씬</small><b>${esc(entry.name)}</b><div class="history no-bar">${shots.map((item, index) =>
                    `<button type="button" tabindex="-1" data-do="result" data-arg="${index}" data-keep-focus ${index === store.session.shot ? 'data-current' : ''}><img src="${item.image}" alt=""></button>`).join('')}${shots.length > 1 ? NB.kbd('PgUp', 'PgDn') : ''}</div>`
                $('.history [data-current]', head)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                links.innerHTML = `<span class="zone-head"><b>조합</b>${NB.zoneKey('board')}</span><span class="label">프리셋</span>${store.presetsOf(entry).map(preset => `<span class="chip">${esc(preset.name)}</span>`).join('') || '<span class="none">없음</span>'}
                    <span class="label">캐릭터</span>${store.charactersOf(entry).map(character => `<span class="chip who">${esc(character.name)}</span>`).join('') || '<span class="none">없음</span>'}`
            }

            NB.on('result', index => store.showResult(+index))
            NB.bind(['board', 'editor'], [
                { on: ['PageUp', 'PageDown'], run: (event, key) => store.showResult(store.session.shot + (key === 'PageDown' ? 1 : -1)) },
            ])
            store.watch(['sheet', 'data', 'select', 'results', 'shot'], draw)
        },
    }
})(window.NB)
