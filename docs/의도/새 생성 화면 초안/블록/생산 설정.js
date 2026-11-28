// 설정: 위에서부터 고른 작업의 것(장수, 폴더, 이 작업에만 덧붙일 프롬프트), 캐릭터마다의 레퍼런스, 대기열 전체의 실행 규칙(순서, 장 사이 쉬기, 오류, 하위 폴더).
// 묶음마다 파란 글씨로 적용 범위를 적는다. 칸은 한 번 만들어 두고 값만 맞춘다(적는 중인 칸은 건드리지 않는다).
// 이미지 세팅(Steps 등)은 여기서 고치지 않는다: 편집 시트의 것이 하나뿐인 원본이고, 여기에는 요약과 그리로 가는 버튼만 있다.
;(NB => {
    const { $, $$, esc, icon } = NB
    const number = (name, label, unit = '') => `<label class="set-number"><span>${label}</span><input data-run="${name}" inputmode="decimal" spellcheck="false" aria-label="${label}">${unit ? `<i>${unit}</i>` : ''}</label>`
    /** A set of choices that takes one tab stop: ← → move the choice, a click picks one. */
    const choice = (name, options, label) => `<div class="switch" tabindex="0" data-choice="${name}" aria-label="${label}">${options.map(([key, text]) =>
        `<button type="button" tabindex="-1" data-do="run-choice" data-arg="${name}:${key}" data-keep-focus>${text}</button>`).join('')}</div>`
    const ORDER = [['character', '캐릭터별'], ['scene', '씬별'], ['manual', '손으로']]
    const DELAY = [['none', '없음'], ['fixed', '고정'], ['random', '랜덤']]
    const SUB = [['none', '없음'], ['character', '캐릭터 이름'], ['scene', '씬 이름']]

    NB.blocks.runset = {
        mount(el) {
            const store = NB.store
            const factory = store.factory
            const fields = () => $$('input, textarea, [data-choice], button[tabindex="0"]', el).filter(field => field.offsetParent !== null && !field.disabled)
            NB.zone({
                name: 'runset', title: '설정', letter: 'S', page: 'production', el: () => el,
                focus() {
                    // 편집 시트가 나와 있으면 이 자리를 시트가 차지하고 있다. 시트를 닫고 들어온다.
                    if (store.session.sheet.open) store.closeSheet()
                    // 방금 바뀐 고른 칸(결과 창에서 넘어올 때)이 칸의 값과 쓸 수 있음에 먼저 반영되어야, 옛 값이 든 칸에 들어가지 않는다.
                    store.flush()
                    const want = factory.state.want ? $(`[data-job="${factory.state.want}"]`, el) : null
                    factory.want('')
                    ;(want ?? fields()[0])?.focus()
                },
                leave: () => getComputedStyle(el).position === 'fixed' ? NB.go('jobs') : false,
            })
            // 다른 블록의 키 배지(씬 편집의 Alt+C)를 쓰므로, 블록이 모두 등록된 뒤 처음 그릴 때 틀을 만든다.
            let refs = null
            let refSignature = null
            const build = () => {
                el.innerHTML = `<div class="zone-head"><b>설정</b>${NB.zoneKey('runset')}<button type="button" tabindex="-1" class="icon-btn float-close" data-do="go" data-arg="jobs">${icon('close', '닫고 작업 표로')}</button></div>
                <section class="set-group" data-group="picked">
                    <h3>고른 작업<span class="scope" data-picked-scope></span><kbd data-zone-only="runset">Alt+1</kbd></h3>
                    <p class="set-name" data-picked-name></p>
                    <div class="field"><span>장수</span><div class="set-row"><input class="set-num" data-job="count" inputmode="numeric" spellcheck="false" aria-label="장수">
                        <span class="nudge"><button type="button" tabindex="-1" data-do="job-count" data-arg="-1" data-keep-focus>${icon('minus', '한 장 줄이기')}</button><button type="button" tabindex="-1" data-do="job-count" data-arg="1" data-keep-focus>${icon('plus', '한 장 늘리기')}</button></span></div></div>
                    <div class="field"><span>폴더</span><div class="set-folder"><button type="button" tabindex="0" data-do="job-folder" data-job="folder"></button>
                        <button type="button" tabindex="-1" class="icon-btn" data-do="job-folder-clear" data-keep-focus>${icon('close', '씬의 폴더로 되돌리기')}</button></div></div>
                    <label class="field"><span>이 작업에만 덧붙일 프롬프트<kbd data-zone-only="jobs">F2</kbd></span><textarea data-job="extra" rows="2" spellcheck="false" placeholder="씬과 캐릭터는 그대로 두고 이 칸에만 더한다"></textarea></label>
                    <div class="set-acts">
                        <button type="button" tabindex="-1" class="act" data-do="jobs-open" data-keep-focus>결과 보기<kbd data-zone-only="jobs">Enter</kbd></button>
                        <button type="button" tabindex="-1" class="act" data-do="go" data-arg="editor">씬 편집${NB.zoneKey('editor', false)}</button>
                        <button type="button" tabindex="-1" class="act" data-do="jobs-retry" data-keep-focus>오류 다시<kbd data-zone-only="jobs">R</kbd></button>
                        <button type="button" tabindex="-1" class="act" data-do="jobs-drop" data-keep-focus>빼기<kbd data-zone-only="jobs">Delete</kbd></button>
                    </div>
                </section>
                <section class="set-group" data-group="refs">
                    <h3>캐릭터 레퍼런스<span class="scope">캐릭터마다</span><kbd data-zone-only="runset">Alt+2</kbd></h3>
                    <div data-refs></div>
                </section>
                <section class="set-group">
                    <h3>실행 규칙<span class="scope">대기열 전체</span><kbd data-zone-only="runset">Alt+3</kbd></h3>
                    <div class="field"><span>도는 순서</span>${choice('order', ORDER, '도는 순서')}</div>
                    <div class="field"><span>장 사이 쉬기</span><div class="set-row">${choice('delay', DELAY, '장 사이 쉬기')}
                        <span data-delay="fixed">${number('fixed', '고정', '초')}</span>
                        <span data-delay="random">${number('min', '최소')}<b>~</b>${number('max', '최대', '초')}</span></div></div>
                    <div class="field"><span>오류가 나면</span><div class="set-row">${number('retry', '오류 난 작업은', '번 다시 해 본다')}${number('streak', '오류가 잇달아', '번이면 멈춘다')}</div></div>
                    <div class="field"><span>하위 폴더로 나누기</span>${choice('sub', SUB, '하위 폴더로 나누기')}</div>
                    <div class="field"><span>이미지 세팅과 시드</span><div class="set-folder"><p class="set-summary" data-summary></p>
                        <button type="button" tabindex="0" class="act" data-do="go" data-arg="editor">편집 시트에서</button></div></div>
                </section>`
                refs = $('[data-refs]', el)
            }

            const busy = field => field === document.activeElement
            // 적는 중인 칸은 건드리지 않는다. 다만 고른 작업이 바뀌었으면(force) 그 칸의 글은 이제 다른 작업의 것이므로 바꾼다.
            let pickedKey = ''
            let force = false
            const put = (field, value) => { if ((force || !busy(field)) && field.value !== String(value)) field.value = value }
            /** The value every item shares, or null when they differ (or there is none). */
            const same = (list, read) => list.length && list.every(item => read(item) === read(list[0])) ? read(list[0]) : null
            const sync = () => {
                if (store.session.page !== 'production') return
                if (!refs) build()
                const { db } = store
                const cells = factory.picked()
                const jobs = cells.map(entry => entry.job).filter(Boolean)
                const key = jobs.map(job => job.id).join('|')
                force = key !== pickedKey
                pickedKey = key
                const pictures = jobs.reduce((sum, job) => sum + job.count, 0)
                $('[data-picked-scope]', el).textContent = jobs.length ? `${NB.count(jobs.length)}개 · ${NB.count(pictures)}장` : cells.length ? `빈칸 ${NB.count(cells.length)}` : '없음'
                $('[data-picked-name]', el).textContent = jobs.length === 1 ? store.jobName(jobs[0]) : jobs.length ? `${store.jobName(jobs[0])} 외 ${NB.count(jobs.length - 1)}` : cells.length ? '숫자를 적거나 Space로 작업을 넣는다' : '표에서 칸을 고른다'
                el.querySelector('[data-group="picked"]').toggleAttribute('data-none', !jobs.length)
                const count = same(jobs, job => job.count)
                const countField = $('[data-job="count"]', el)
                put(countField, jobs.length ? count ?? '' : '')
                countField.placeholder = jobs.length && count === null ? '여러 값' : ''
                const folder = same(jobs, job => store.jobFolder(job))
                const folderField = $('[data-job="folder"]', el)
                folderField.innerHTML = `${icon('folder')}${jobs.length ? esc(folder === null ? '여러 폴더' : folder.replaceAll('/', '\\')) : '—'}`
                folderField.title = folder?.replaceAll('/', '\\') ?? ''
                $('[data-do="job-folder-clear"]', el).hidden = !jobs.some(job => job.folder)
                const extra = same(jobs, job => job.extra)
                const extraField = $('[data-job="extra"]', el)
                put(extraField, extra ?? '')
                NB.fitText(extraField)
                extraField.placeholder = jobs.length > 1 && extra === null ? '작업마다 다르다. 적으면 고른 작업 전부에 같은 글이 들어간다' : '씬과 캐릭터는 그대로 두고 이 칸에만 더한다'
                for (const field of $$('[data-job]', el)) field.disabled = !jobs.length
                force = false

                // 캐릭터 레퍼런스: 표의 열이 된 캐릭터마다 한 줄. 줄의 구성이 바뀔 때만 다시 만든다.
                const characters = store.planColumns().filter(Boolean)
                const signature = characters.map(character => character.id + character.name).join('|')
                if (signature !== refSignature) {
                    refSignature = signature
                    refs.innerHTML = characters.length ? characters.map(character => `<div class="set-ref"><b>${esc(character.name)}</b>
                        <div class="switch" tabindex="0" data-choice="ref:${character.id}" aria-label="${esc(character.name)} 레퍼런스">
                            <button type="button" tabindex="-1" data-do="ref-choice" data-arg="${character.id}:off" data-keep-focus>씬대로</button>
                            <button type="button" tabindex="-1" data-do="ref-choice" data-arg="${character.id}:on" data-keep-focus>Precise Reference</button></div>
                        <label class="set-number"><span>강도</span><input data-ref="${character.id}" inputmode="decimal" spellcheck="false" aria-label="${esc(character.name)} 레퍼런스 강도"></label></div>`).join('')
                        : '<p class="none">표에 캐릭터 열이 생기면 여기에 줄이 나온다</p>'
                }
                for (const character of characters) {
                    const on = Boolean(character.precise)
                    for (const button of $$(`[data-choice="ref:${character.id}"] button`, refs)) button.toggleAttribute('data-current', button.dataset.arg.endsWith(on ? ':on' : ':off'))
                    const strength = $(`[data-ref="${character.id}"]`, refs)
                    put(strength, character.preciseStrength ?? 0.6)
                    strength.closest('label').toggleAttribute('data-off', !on)
                }

                for (const name of ['order', 'delay', 'sub']) for (const button of $$(`[data-choice="${name}"] button`, el)) button.toggleAttribute('data-current', button.dataset.arg === `${name}:${db.run[name]}`)
                for (const field of $$('[data-run]', el)) put(field, db.run[field.dataset.run])
                for (const part of $$('[data-delay]', el)) part.hidden = part.dataset.delay !== db.run.delay
                $('[data-summary]', el).textContent = db.pins.includes('settings')
                    ? `공통 · ${db.shared.steps} steps · Guidance ${db.shared.guidance} · ${db.shared.sampler} · Rescale ${db.shared.rescale} · 시드 ${String(db.seed).trim() || '무작위'}`
                    : `씬마다 따로 정해 두었다 · 시드 ${String(db.seed).trim() || '무작위'}`
            }

            // ---- 동작 ---------------------------------------------------------
            const ids = () => factory.pickedJobs().map(job => job.id)
            const pickFolder = async () => {
                const jobs = factory.pickedJobs()
                if (!jobs.length) return
                const picked = await NB.backend.pickFolder(jobs[0].folder ?? store.db.scenes.find(entry => entry.id === jobs[0].sceneId)?.folder ?? '', '저장할 폴더')
                if (picked === null) return
                const path = picked.trim().replace(/\\/g, '/').replace(/\/+$/, '')
                if (!/^[A-Za-z]:(\/|$)/.test(path)) { NB.toast('드라이브부터 적어 주세요 (예: E:\\그림)'); return }
                store.patchJobs(jobs.map(job => job.id), { folder: path })
                NB.toast(`${NB.count(jobs.length)}작업의 폴더 · ${path.replaceAll('/', '\\')}`)
            }
            /** Moves a choice group one step, wrapping around. */
            const turn = (group, direction) => {
                const buttons = $$('button', group)
                const now = buttons.findIndex(button => button.hasAttribute('data-current'))
                const next = buttons[(now + direction + buttons.length) % buttons.length]
                if (group.dataset.choice.startsWith('ref:')) store.setCharacterRef(group.dataset.choice.slice(4), 'precise', next.dataset.arg.endsWith(':on'))
                else store.setRun(...next.dataset.arg.split(':'))
            }
            const nudge = (field, direction) => {
                const step = field.dataset.ref ? 0.05 : ['fixed', 'min', 'max'].includes(field.dataset.run) ? 0.5 : 1
                const value = Math.round(((Number(field.value) || 0) + direction * step) * 100) / 100
                field.value = Math.max(0, value)
                field.dispatchEvent(new Event('input', { bubbles: true }))
            }

            el.addEventListener('input', event => {
                const field = event.target
                if (field.dataset.run) store.setRun(field.dataset.run, field.value)
                else if (field.dataset.ref) store.setCharacterRef(field.dataset.ref, 'preciseStrength', field.value)
                else if (field.dataset.job === 'extra') store.patchJobs(ids(), { extra: field.value })
                else if (field.dataset.job === 'count' && Number(field.value) > 0) factory.fill(Number(field.value))
            })
            // 칸을 떠나면 다듬어진 값(범위 안으로 잘린 값)을 다시 보인다.
            el.addEventListener('focusout', () => queueMicrotask(sync))
            NB.on('run-choice', arg => store.setRun(...arg.split(':')))
            NB.on('ref-choice', arg => { const [id, value] = arg.split(':'); store.setCharacterRef(id, 'precise', value === 'on') })
            NB.on('job-count', direction => {
                for (const job of factory.pickedJobs()) store.countJob(job.id, +direction)
                // 장수 칸에 포커스가 있어도 버튼으로 바꾼 값은 칸에 보여야 한다.
                pickedKey = ''
            })
            NB.on('job-folder', pickFolder)
            NB.on('job-folder-clear', () => store.patchJobs(ids(), { folder: null }))
            const active = selector => document.activeElement?.matches(selector) ? document.activeElement : null
            NB.bind('runset', [
                { on: ['Tab', 'Shift+Tab'], caps: ['Tab', 'Shift+Tab'], label: '다음·이전 칸', run: (event, key) => {
                    const list = fields()
                    const index = list.indexOf(document.activeElement)
                    list[(index + (key === 'Tab' ? 1 : -1) + list.length) % list.length]?.focus()
                } },
                // 묶음 이름 옆의 키로 그 묶음의 첫 칸에 바로 간다(편집의 Alt+숫자와 같다).
                { on: /^Alt\+[1-3]$/, run: (event, key) => { fields().find(field => field.closest('.set-group') === $$('.set-group', el)[+key.slice(-1) - 1])?.focus() } },
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '고르기', run: (event, key) => { const group = active('[data-choice]'); if (!group) return false; turn(group, key === 'ArrowRight' ? 1 : -1) } },
                { on: ['ArrowUp', 'ArrowDown'], caps: ['↑ ↓'], label: '숫자', run: (event, key) => { const field = active('input'); if (!field) return false; nudge(field, key === 'ArrowUp' ? 1 : -1) } },
                { on: ['Enter', 'Space'], run: () => { const group = active('[data-choice]'); if (!group) return false; turn(group, 1) } },
                // 적던 칸에서 Enter는 표로 돌아간다(덧붙임에서 줄을 바꾸려면 Shift+Enter).
                { on: 'Enter', caps: ['Enter'], label: '표로', run: () => { if (!active('input, textarea')) return false; NB.go('jobs') } },
                { on: 'Escape', run: () => { NB.go('jobs') } },
            ])
            // 포커스가 있던 칸이 쓸 수 없게 되거나 숨으면(작업을 뺐을 때, 쉬기를 '없음'으로 바꿨을 때) 포커스가 블록 밖으로 떨어진다. 첫 칸으로 되돌린다.
            const keepFocus = () => {
                if (NB.currentZone() !== 'runset' || NB.overlayOpen() || store.session.page !== 'production') return
                const active = document.activeElement
                if (!el.contains(active) || active.disabled || active.offsetParent === null) fields()[0]?.focus()
            }
            store.watch(['queue', 'factory', 'data', 'page'], () => { sync(); keepFocus() })
        },
    }
})(window.NB)
