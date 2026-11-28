// 편집 시트의 틀: 갤러리가 보이는 채로 오른쪽에서 나온다. 머리줄(씬 이름, 이 씬의 기록)과 열고 닫기를 맡고,
// 안의 조합 블록과 편집 블록은 각자 파일이 그린다. 낮은 창에서는 한 블록씩 보이고 조합은 칩 한 줄로 접힌다.
// 기록 썸네일은 한 번 누르면 크게 보이고 두 번 누르면 그 값이 편집 칸에 실린다(그 일은 기록 블록이 한다).
;(NB => {
    const { $, esc, icon } = NB

    NB.blocks.sheet = {
        mount(el) {
            const store = NB.store
            const head = $('[data-sheet-head]', el)
            const links = $('[data-sheet-links]', el)

            /** Closing always lands on the gallery, where the scene that was open stays selected. */
            // 기록을 보던 중이면 기록에 남는다(갤러리로 가면 기록까지 닫힌다).
            NB.closeSheet = () => { store.closeSheet(); if (store.session.history.open) NB.go('history'); else NB.goHome() }
            const draw = topics => {
                // 보는 기록만 바뀌었으면 머리줄을 다시 만들지 않고 표시만 옮긴다(누르는 사이에 썸네일이 바뀌지 않게).
                if (!['sheet', 'data', 'select', 'results'].some(topic => topics.has(topic)) && store.session.sheet.open) {
                    const current = store.sceneResults()[store.session.shot]?.id
                    for (const button of NB.$$('.history button', head)) button.toggleAttribute('data-current', button.dataset.arg === current)
                    $('.history [data-current]', head)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                    return
                }
                const { open, view } = store.session.sheet
                el.toggleAttribute('data-open', open)
                el.dataset.view = view
                document.body.toggleAttribute('data-sheet-open', open)
                if (!open) return
                const entry = store.scene()
                const shots = store.sceneResults()
                const historyKey = NB.zoneKey('history', false)
                head.innerHTML = `<b>${esc(entry.name)}</b>
                    <button type="button" tabindex="-1" class="icon-btn" data-do="scene-rename" data-keep-focus>${icon('pencil', '씬 이름 바꾸기')}</button><small>씬</small>
                    <div class="history no-bar" data-wheel-x>${shots.map((item, index) =>
                        `<button type="button" tabindex="-1" data-do="result-show" data-dbl="result-load" data-arg="${item.id}" data-keep-focus title="누르면 크게 · 두 번 누르면 이 값으로 편집" ${index === store.session.shot ? 'data-current' : ''}><img src="${item.image}" alt=""></button>`).join('')}</div>
                    ${shots.length > 1 ? `<span class="history-keys"><kbd data-do="result-step" data-arg="-1" data-keep-focus>PgUp</kbd><kbd data-do="result-step" data-arg="1" data-keep-focus>PgDn</kbd></span>` : ''}
                    ${shots.length && historyKey ? `<button type="button" tabindex="-1" class="act history-open" data-do="history-toggle">${icon('expand')}기록 ${shots.length}${historyKey}</button>` : ''}
                    <button type="button" tabindex="-1" class="icon-btn" data-do="sheet-close">${icon('close', '시트 닫기')}</button>`
                $('.history [data-current]', head)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                links.innerHTML = `<span class="zone-head"><b>조합</b>${NB.zoneKey('board')}</span><span class="label">프리셋</span>${store.presetsOf(entry).map(preset => `<span class="chip">${esc(preset.name)}</span>`).join('') || '<span class="none">없음</span>'}
                    <span class="label">캐릭터</span>${store.charactersOf(entry).map(character => `<span class="chip who">${esc(character.name)}</span>`).join('') || '<span class="none">없음</span>'}`
            }
            const stepResult = direction => store.showResult(store.session.shot + direction)

            NB.on('result-step', direction => stepResult(+direction))
            NB.on('scene-rename', () => NB.editItem('scene', store.scene()))
            NB.on('sheet-close', () => NB.closeSheet())
            NB.bind(['board', 'editor'], [
                { on: ['PageUp', 'PageDown'], run: (event, key) => stepResult(key === 'PageDown' ? 1 : -1) },
            ])
            store.watch(['sheet', 'data', 'select', 'results', 'shot'], draw)
        },
    }
})(window.NB)
