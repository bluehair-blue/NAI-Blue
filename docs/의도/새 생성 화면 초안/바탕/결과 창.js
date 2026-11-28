// 생산 화면의 결과 뷰어 모달. 창을 닫지 않고 ← →로 이미지, ↑ ↓로 작업을 대기열 순서대로 넘겨 본다.
// X로 제외 표시하면 해당 이미지는 완료 수에서 빠지고, 부족한 수량만큼 대기열에 다시 추가된다. 편집으로 이동하면 창이 닫히고 해당 작업에 포커스가 이동한다.
// 원본 크기(1:1) 보기는 이미지 화면의 기록 블록이 담당한다. 실제 앱에서는 Dialog 컴포넌트로 대체한다.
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
        // 뷰어를 보는 중에도 대기열이 계속 실행되므로, 이동·렌더링 전에 목록을 갱신하고 현재 이미지 인덱스를 다시 찾는다.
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
                    <p class="viewer-where"><span class="meta">${mine.findIndex(entry => entry.result === result) + 1}/${mine.length}장 · 채택 ${job.done}/${job.count}</span>${NB.kbd('←', '→')}</p>
                    <div class="viewer-strip">${mine.map(entry => `<button type="button" tabindex="-1" data-shot="${entry.result.id}" ${entry.result === result ? 'data-current' : ''} ${entry.result.bad ? 'data-bad' : ''}><img src="${entry.result.image}" alt=""></button>`).join('')}</div>
                    <p class="meta">seed ${result.seed} · ${esc(String(state.size).split(' ')[0])} · ${state.steps} steps</p>
                    <p class="meta viewer-folder" title="${esc(state.folder.replaceAll('/', '\\'))}">${esc(state.folder.replaceAll('/', '\\'))}</p>
                    <p class="viewer-prompt" data-select>${esc(state.prompt)}</p>
                    <div class="viewer-acts">
                        <button type="button" class="act viewer-mark" data-act="mark" ${result.bad ? 'data-current' : ''}>${result.bad ? '제외 해제' : '제외 · 다시 생성'}<kbd>X</kbd></button>
                        <button type="button" class="act" data-act="extra">추가 프롬프트 수정<kbd>F2</kbd></button>
                        <button type="button" class="act" data-act="scene">씬 편집<kbd>E</kbd></button>
                        <button type="button" class="act" data-act="close">닫기<kbd>Esc</kbd></button>
                    </div>
                </div>`
            $('[data-current]', panel)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        const step = direction => { refresh(); index = NB.clamp(index + direction, 0, list.length - 1); draw() }
        // 이전·다음 작업의 첫 이미지로 건너뛴다.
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
