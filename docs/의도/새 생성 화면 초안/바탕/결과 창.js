// 생산 화면에서 결과를 크게 보는 창. 창을 닫지 않고 ← →로 장을, ↑ ↓로 작업을 넘기며 본다(대기열 순서대로 이어진다).
// 못 쓸 장에 표시하면(X) 그 장은 만든 수에서 빠지고, 작업이 그만큼 다시 대기에 들어간다. 고치기는 창을 닫고 그 작업의 칸으로 간다.
// 원본 크기로 보는 것은 이미지 화면의 기록 블록이 맡는다. 앱에서는 dialog 부품이 이 자리를 맡는다.
;(NB => {
    const { $, esc } = NB
    /** Opens on a job's first picture (`jobId`) or on one picture (`resultId`). */
    NB.resultWindow = ({ jobId, resultId }) => {
        const store = NB.store
        const factory = store.factory
        let list = factory.shots()
        let index = list.findIndex(entry => resultId ? entry.result.id === resultId : entry.job.id === jobId)
        if (index < 0) return
        const el = NB.openOverlay('<div class="panel viewer"></div>', event => {
            const key = NB.keyName(event)
            const run = { ArrowLeft: () => step(-1), ArrowRight: () => step(1), ArrowUp: () => hop(-1), ArrowDown: () => hop(1), X: mark, F2: () => leave('extra'), E: () => leave('scene') }[key]
            if (!run) return
            event.preventDefault()
            run()
            return true
        })
        el.classList.add('wide')
        const panel = $('.viewer', el)
        // 보는 동안에도 대기열은 돈다. 넘기거나 그리기 전에 목록을 새로 읽고, 보던 장의 자리를 다시 찾는다.
        const refresh = () => {
            const seen = list[index]?.result.id
            list = factory.shots()
            index = Math.max(0, list.findIndex(entry => entry.result.id === seen))
        }
        const draw = () => {
            refresh()
            const { job, result } = list[index]
            const jobs = [...new Set(list.map(entry => entry.job))]
            const mine = list.filter(entry => entry.job === job)
            const state = result.state
            panel.innerHTML = `<div class="viewer-stage"><img src="${result.image}" alt="" ${result.bad ? 'data-bad' : ''}></div>
                <div class="viewer-side">
                    <p class="viewer-where"><span class="meta">작업 ${jobs.indexOf(job) + 1}/${jobs.length}</span>${NB.kbd('↑', '↓')}</p>
                    <h2>${esc(store.jobName(job))}</h2>
                    <p class="viewer-where"><span class="meta">${mine.findIndex(entry => entry.result === result) + 1}/${mine.length}장 · 쓸 만한 것 ${job.done}/${job.count}</span>${NB.kbd('←', '→')}</p>
                    <div class="viewer-strip">${mine.map(entry => `<button type="button" tabindex="-1" data-shot="${entry.result.id}" ${entry.result === result ? 'data-current' : ''} ${entry.result.bad ? 'data-bad' : ''}><img src="${entry.result.image}" alt=""></button>`).join('')}</div>
                    <p class="meta">seed ${result.seed} · ${esc(String(state.size).split(' ')[0])} · ${state.steps} steps</p>
                    <p class="meta viewer-folder" title="${esc(state.folder.replaceAll('/', '\\'))}">${esc(state.folder.replaceAll('/', '\\'))}</p>
                    <p class="viewer-prompt" data-select>${esc(state.prompt)}</p>
                    <div class="viewer-acts">
                        <button type="button" class="act viewer-mark" data-act="mark" ${result.bad ? 'data-current' : ''}>${result.bad ? '못 씀 표시 풀기' : '못 씀 · 다시 뽑기'}<kbd>X</kbd></button>
                        <button type="button" class="act" data-act="extra">이 작업만 고치기<kbd>F2</kbd></button>
                        <button type="button" class="act" data-act="scene">씬 편집<kbd>E</kbd></button>
                        <button type="button" class="act" data-act="close">닫기<kbd>Esc</kbd></button>
                    </div>
                </div>`
            $('[data-current]', panel)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        const step = direction => { refresh(); index = NB.clamp(index + direction, 0, list.length - 1); draw() }
        // 이웃 작업의 첫 장으로 건너뛴다.
        const hop = direction => {
            refresh()
            const job = list[index].job
            const next = direction > 0 ? list.findIndex((entry, at) => at > index && entry.job !== job) : list.findLastIndex((entry, at) => at < index && entry.job !== job)
            if (next < 0) return
            index = direction > 0 ? next : list.findIndex(entry => entry.job === list[next].job)
            draw()
        }
        const mark = () => {
            const { result } = list[index]
            store.markShot(result, !result.bad)
            draw()
        }
        /** Closes the window and goes to fix what made this picture: the job's own extra prompt, or its scene in the edit sheet. */
        const leave = target => {
            const { job } = list[index]
            NB.closeOverlay()
            factory.focusJob(job.id)
            if (target === 'extra') { factory.want('extra'); NB.go('runset') } else NB.go('editor')
        }
        el.addEventListener('click', event => {
            const shot = event.target.closest('[data-shot]')
            const act = event.target.closest('[data-act]')?.dataset.act
            if (shot) { index = list.findIndex(entry => entry.result.id === shot.dataset.shot); draw() }
            else if (act === 'mark') mark()
            else if (act === 'close') NB.closeOverlay()
            else if (act) leave(act)
        })
        el.focus()
        draw()
    }
})(window.NB)
