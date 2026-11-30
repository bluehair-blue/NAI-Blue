// 편집 시트 컨테이너: 갤러리가 보이는 상태로 우측에서 슬라이드되어 열린다. 헤더(씬 이름, 생성 기록 썸네일)와 열기·닫기를 담당하며,
// 내부의 조합·편집 블록은 각 파일이 렌더링한다. 높이가 낮은 창에서는 한 번에 한 블록만 표시하고 조합은 요약 칩 한 줄로 접는다.
// 썸네일 클릭 시 기록 블록에서 확대되고, 더블클릭 시 해당 기록의 설정을 편집기에 불러온다.
// 시트 요소의 data-kind(session.sheet.kind)가 character이면 배치.css가 조합·편집을 숨기고 시트 안의 캐릭터 편집만 보인다.
// 생산 팝업에서 연 시트(session.sheet.from이 production)는 위쪽에 돌아갈 길을 적고, 닫으면 생산 팝업으로 포커스를 돌린다.
;(NB => {
    const { $, esc, icon } = NB

    NB.blocks.sheet = {
        mount(el) {
            const store = NB.store
            const head = $('[data-sheet-head]', el)
            const links = $('[data-sheet-links]', el)
            const fromProduction = () => store.session.sheet.from === 'production' && store.session.production.open

            /** Closing lands where the sheet was opened from: the production popup when it is still open, otherwise the gallery with the scene still selected. */
            // 기록 블록이 열려 있으면 기록 블록에 포커스를 남긴다(갤러리로 이동하면 기록까지 닫히기 때문).
            NB.closeSheet = () => {
                const from = store.closeSheet()
                if (from === 'production' && store.session.production.open) NB.go('production')
                else if (store.session.history.open) NB.go('history')
                else NB.goHome()
            }
            const back = () => fromProduction() ? `<span class="sheet-from">생산에서 엶 · Esc로 돌아가기</span>` : ''
            const close = `<button type="button" tabindex="-1" class="icon-btn" data-do="sheet-close">${icon('close', '시트 닫기')}</button>`
            const draw = topics => {
                // 선택된 기록만 바뀐 경우 헤더를 다시 렌더링하지 않고 강조 표시만 옮긴다(더블클릭 도중 요소 교체 방지).
                if (!['sheet', 'data', 'select', 'results', 'production'].some(topic => topics.has(topic)) && store.session.sheet.open) {
                    if (store.session.sheet.kind === 'character') {
                        const title = $('b', head)
                        if (title) title.textContent = store.characterOf(store.session.sheet.characterId)?.name ?? '캐릭터'
                        return
                    }
                    const current = store.sceneResults()[store.session.shot]?.id
                    for (const button of NB.$$('.history button', head)) button.toggleAttribute('data-current', button.dataset.arg === current)
                    $('.history [data-current]', head)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
                    return
                }
                const { open, view, kind, characterId } = store.session.sheet
                el.toggleAttribute('data-open', open)
                el.dataset.view = view
                el.dataset.kind = kind
                document.body.toggleAttribute('data-sheet-open', open)
                if (!open) return
                if (kind === 'character') {
                    // 캐릭터 편집의 본문은 자료.js가 그린다. 헤더는 이름과 돌아갈 길만 맡는다.
                    head.innerHTML = `<b>${esc(store.characterOf(characterId)?.name ?? '캐릭터')}</b><small>캐릭터</small>${back()}${close}`
                    return
                }
                const entry = store.scene()
                const shots = store.sceneResults()
                const historyKey = NB.zoneKey('history', false)
                head.innerHTML = `<b>${esc(entry.name)}</b>
                    <button type="button" tabindex="-1" class="icon-btn" data-do="scene-rename" data-keep-focus>${icon('pencil', '씬 이름 변경')}</button><small>씬</small>${back()}
                    <div class="history no-bar" data-wheel-x>${shots.map((item, index) =>
                        `<button type="button" tabindex="-1" data-do="result-show" data-dbl="result-load" data-arg="${item.id}" data-keep-focus title="클릭해 크게 보기 · 더블클릭해 편집기에 불러오기" ${index === store.session.shot ? 'data-current' : ''}><img src="${item.image}" alt=""></button>`).join('')}</div>
                    ${shots.length > 1 ? `<span class="history-keys"><kbd data-do="result-step" data-arg="-1" data-keep-focus>PgUp</kbd><kbd data-do="result-step" data-arg="1" data-keep-focus>PgDn</kbd></span>` : ''}
                    ${shots.length && historyKey ? `<button type="button" tabindex="-1" class="act history-open" data-do="history-toggle">${icon('expand')}기록 ${shots.length}${historyKey}</button>` : ''}
                    ${close}`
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
            store.watch(['sheet', 'data', 'typing', 'select', 'results', 'shot', 'production'], draw)
        },
    }
})(window.NB)
