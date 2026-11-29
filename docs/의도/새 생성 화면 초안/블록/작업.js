// 작업 블록: 생산 화면의 메인 영역. 씬(행) × 캐릭터(열) 매트릭스에서 작업을 구성하고 진행 상황 모니터링과 결과 검수를 수행한다.
// 3가지 보기 모드를 제공한다: 표(장수와 진행률), 이미지(셀마다 최신 결과 썸네일), 목록(실행 순서별 상태·폴더·오류 요약).
// 작업이 하나도 없으면 사용 안내가 표시되며, 작업이 추가되면 닫히고 헤더의 도움말 버튼(F1)으로 언제든 다시 열 수 있다.
// 커서와 선택 상태는 생산 상태.js가 관리하며 설정 블록·결과 뷰어와 공유한다. 생산 화면의 기본 포커스 블록이므로 화면 단위로만 제거한다.
;(NB => {
    const { $, esc, icon } = NB
    const VIEWS = [['table', '표'], ['thumbs', '이미지'], ['list', '목록']]
    const FILTERS = { all: '전체', left: '남음', error: '오류', done: '완료' }
    const STATES = { wait: '대기', run: '생성 중', done: '완료', error: '오류' }
    const tail = path => path.split('/').slice(-2).join('\\')
    const k = (...keys) => NB.kbd(...keys)
    // 대량 생산 진행 순서 안내: 각 단계에서 사용할 블록과 단축키를 순서대로 설명한다.
    const GUIDE = [
        ['캐릭터를 선택해요', () => `재료${k('Alt+A')}의 <em>1 캐릭터</em> 목록에서${k('↑', '↓')}로 이동하고${k('Space')}로 선택해요. 선택한 캐릭터마다 표에 열이 추가돼요.`],
        ['씬을 선택해요', () => `${k('Tab')}으로 <em>2 씬</em> 목록으로 이동해 같은 방식으로 선택해요. 씬은 표의 행이 되며, 선택한 씬과 캐릭터가 교차하는 셀마다 작업이 추가돼요.
            기본 장수는 재료 상단의 <em>선택 시 N장씩</em> 설정을 따르며, 재료 패널에서 숫자를 입력해 바로 바꿀 수 있어요. 캐릭터를 선택하지 않고 씬만 고르면 씬에 원래 연결된 캐릭터 설정(<em>씬 그대로</em> 열)으로 추가돼요.`],
        ['작업별 생성 장수를 정해요', () => `작업 표${k('Alt+Z')}에서 방향키로 셀을 이동하고 숫자를 입력하면 생성 장수가 설정돼요. 여러 셀은${k('Shift+방향키')}로 범위 선택하고, 씬·캐릭터 헤더 셀에서는 해당 행·열 전체,${k('Ctrl+A')}로는 표 전체를 선택해요.
            빈 셀에 작업 추가는${k('Space')}, 제거는${k('Delete')}예요.`],
        ['저장 폴더, 레퍼런스, 대기 시간을 설정해요', () => `설정${k('Alt+S')}에서 선택한 작업의 저장 폴더와 추가 프롬프트, 캐릭터별 레퍼런스, 실행 순서, 이미지 간 대기 시간(고정·랜덤), 오류 처리 규칙을 설정해요.
            이미지 세팅과 시드는 편집 시트${k('Alt+C')}의 설정을 그대로 사용해요.`],
        ['생산을 시작해요', () => `시작은${k('Ctrl+Enter')}, 일시정지는${k('Ctrl+.')}이에요. 일시정지해도 남은 작업은 유지되며, 다시 시작하면 이어서 진행돼요.
            셀의 <em>3/20</em>은 생성 중, <em>✓</em>는 완료, 붉은 셀은 오류 상태예요. 하단 진행${k('Alt+V')} 영역에서 전체 진행률과 예상 남은 시간을 확인할 수 있어요.`],
        ['결과를 검수하고 필요한 이미지만 다시 생성해요', () => `셀에서${k('Enter')}를 누르면 결과 뷰어가 열려요. 이미지는${k('←', '→')}, 작업은${k('↑', '↓')}로 이동하며, 제외할 이미지에서${k('X')}를 누르면 완료 수에서 빠져 해당 수량만큼 다시 생성돼요.
            프롬프트를 수정하려면 추가 프롬프트${k('F2')}나 씬 편집${k('Alt+C')}을 이용하세요. 오류가 발생한 작업은${k('R')}, 오류 작업 전체는${k('Shift+R')}로 다시 대기열에 넣을 수 있어요.`],
    ]

    NB.blocks.jobs = {
        mount(el) {
            const store = NB.store
            const factory = store.factory
            const state = factory.state
            NB.zone({ name: 'jobs', title: '작업', letter: 'Z', page: 'production', home: true, el: () => el, focus() { el.focus(); store.touch('factory') } })
            el.innerHTML = '<header class="jobs-head"></header><div class="jobs-body"></div>'
            const head = $('.jobs-head', el)
            const body = $('.jobs-body', el)
            let help = false    // 작업이 있는 상태에서 사용자가 도움말을 직접 열었는지 여부
            const empty = () => !store.session.queue.items.length && !store.planRows().length
            const guide = () => `<div class="jobs-guide"><h3>대량 생산 진행 순서</h3><ol>${GUIDE.map(([title, text]) => `<li><b>${title}</b><p>${text()}</p></li>`).join('')}</ol>
                <p class="none">${empty() ? `작업을 추가하면 이 안내는 닫혀요. 제목 옆 도움말 버튼${k('F1')}으로 언제든 다시 볼 수 있어요.` : `표로 돌아가기${k('Esc')}`}</p></div>`

            const amount = job => job.state === 'error' ? `오류<small>${job.done}/${job.count}</small>`
                : job.state === 'done' ? `${icon('check')}${NB.count(job.count)}`
                : job.done || job.state === 'run' ? `${job.done}/${NB.count(job.count)}`
                : NB.count(job.count)
            const drawHead = () => {
                const counts = Object.fromEntries(factory.FILTERS.map(key => [key, 0]))
                for (const job of store.session.queue.items) { counts.all++; counts[job.state === 'run' || job.state === 'wait' ? 'left' : job.state]++ }
                // 재료·설정 패널이 접히는 좁은 폭에서는 제목 옆에 오버레이 열기 버튼을 표시한다(배치.css).
                const open = (name, label) => `<button type="button" tabindex="-1" class="act jobs-open" data-do="go" data-arg="${name}">${label}${NB.zoneKey(name, false)}</button>`
                head.innerHTML = `<div class="zone-head"><b>작업</b>${NB.zoneKey('jobs')}
                        <button type="button" tabindex="-1" class="act jobs-help" data-do="jobs-help" data-keep-focus ${help || empty() ? 'data-current' : ''}>${icon('help', '진행 순서 안내 보기')}<kbd data-zone-only="jobs">F1</kbd></button></div>${open('mats', '재료')}${open('runset', '설정')}
                    <div class="switch jobs-filter">${factory.FILTERS.map(key =>
                        `<button type="button" tabindex="-1" data-do="jobs-filter" data-arg="${key}" data-keep-focus data-filter="${key}" ${state.view === 'list' && state.filter === key ? 'data-current' : ''}>${FILTERS[key]} ${NB.count(counts[key])}</button>`).join('')}<kbd data-zone-only="jobs">F</kbd></div>
                    <div class="switch jobs-view">${VIEWS.map(([key, label]) =>
                        `<button type="button" tabindex="-1" data-do="jobs-view" data-arg="${key}" data-keep-focus ${state.view === key ? 'data-current' : ''}>${label}</button>`).join('')}${icon('swap')}<kbd data-zone-only="jobs">V</kbd></div>`
            }
            const drawTable = (thumbs, focused) => {
                const rows = store.planRows()
                const columns = store.planColumns()
                if (!rows.length) return `<p class="none jobs-empty">재료에서 캐릭터와 씬을 선택하면 작업이 추가돼요 ${NB.kbd('Alt+A')}<br>이미지 화면에서 대기열에 추가한 씬도 여기에 표시돼요</p>`
                const picked = new Set(factory.picked().map(entry => `${entry.sceneId}|${entry.characterId ?? '~'}`))
                const at = (row, column) => focused && row === state.row && column === state.column ? 'data-cursor' : ''
                const headCell = (key, row, column, html, title = '') =>
                    `<div class="cell head ${row >= 0 ? 'side' : column >= 0 ? 'top' : 'top side'}" data-do="job-pick" data-arg="${key}" ${title ? `title="${esc(title)}"` : ''} ${at(row, column)}>${html}</div>`
                const top = headCell('|', -1, -1, '<small>씬 ＼ 캐릭터</small>') + columns.map((character, column) => headCell(`|${character?.id ?? '~'}`, -1, column,
                    character ? `<b>${esc(character.name)}</b><small>${character.precise ? `Precise ${character.preciseStrength ?? 0.6}` : ''}</small>` : '<b>씬 그대로</b><small>기본 연결 캐릭터</small>')).join('')
                const lines = rows.map((entry, row) => headCell(`${entry.id}|`, row, -1,
                    `<b>${esc(entry.name)}</b><small>${esc([...store.presetsOf(entry).map(preset => preset.name), tail(entry.folder)].join(' · '))}</small>`, entry.folder.replaceAll('/', '\\'))
                    + columns.map((character, column) => {
                        const key = `${entry.id}|${character?.id ?? '~'}`
                        const job = store.jobOf(entry.id, character?.id ?? null)
                        const shot = thumbs && job ? store.shotsOf(job.id).findLast(result => !result.bad) : null
                        const marks = job ? `${job.extra.trim() ? '<i title="이 작업에 추가된 프롬프트가 있어요">＋</i>' : ''}${job.folder ? `<i title="${esc(job.folder.replaceAll('/', '\\'))}">${icon('folder')}</i>` : ''}` : ''
                        return `<div class="cell" data-do="job-pick" data-dbl="job-view" data-arg="${key}" data-state="${job?.state ?? 'none'}" ${picked.has(key) ? 'data-picked' : ''} ${at(row, column)}
                            ${job ? `style="--part:${Math.min(1, job.done / job.count)}"` : ''} ${job?.error ? `title="${esc(job.error)}"` : ''}>${shot ? `<img src="${shot.image}" alt="">` : ''}<span>${job ? amount(job) : '·'}</span>${marks ? `<em>${marks}</em>` : ''}</div>`
                    }).join('')).join('')
                return `<div class="jobs-grid" ${thumbs ? 'data-thumbs' : ''} style="--columns:${columns.length}">${top}${lines}</div>`
            }
            const drawList = focused => {
                const jobs = factory.listJobs()
                if (!jobs.length) return `<p class="none jobs-empty">${state.filter === 'all' ? '작업이 없어요' : `${FILTERS[state.filter]} 상태인 작업이 없어요`}</p>`
                const picked = new Set(factory.pickedJobs().map(job => job.id))
                const order = new Map(store.session.queue.items.map((job, index) => [job.id, index + 1]))
                return `<div class="jobs-rows"><div class="job-row head"><i>순서</i><b>작업</b><span>상태</span><span>장수</span><span>폴더</span><small>오류 · 추가 프롬프트</small></div>${jobs.map((job, index) =>
                    `<div class="job-row" data-do="job-row" data-dbl="job-view" data-arg="${job.id}" data-state="${job.state}" ${picked.has(job.id) ? 'data-picked' : ''} ${focused && index === state.at ? 'data-cursor' : ''} style="--part:${Math.min(1, job.done / job.count)}">
                        <i>${order.get(job.id)}</i><b>${esc(store.jobName(job))}</b><span class="job-state">${STATES[job.state]}</span><span class="job-count">${job.done}/${NB.count(job.count)}</span>
                        <span class="job-folder" title="${esc(store.jobFolder(job).replaceAll('/', '\\'))}">${esc(tail(store.jobFolder(job)))}</span><small>${esc(job.error || job.extra)}</small></div>`).join('')}</div>`
            }
            const draw = topics => {
                if (store.session.page !== 'production') return
                drawHead()
                const focused = document.activeElement === el
                const [left, top] = [body.scrollLeft, body.scrollTop]
                body.innerHTML = empty() ? guide() : state.view === 'list' ? drawList(focused) : drawTable(state.view === 'thumbs', focused)
                NB.guideOver(el, help && !empty() ? guide() : '', el)
                Object.assign(body, { scrollLeft: left, scrollTop: top })
                // 작업이 실행되는 동안 스크롤 위치가 튀지 않도록 커서가 실제로 이동했을 때만 자동 스크롤한다.
                if (['factory', 'zone', 'page'].some(topic => topics.has(topic))) $('[data-cursor]', body)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }

            // ---- 액션 ---------------------------------------------------------
            const split = key => { const [sceneId, characterId] = key.split('|'); return [sceneId, characterId === '~' ? null : characterId] }
            const jobAt = key => /\|/.test(key) ? store.jobOf(...split(key)) : store.session.queue.items.find(job => job.id === key)
            const view = job => {
                if (!job || !store.shotsOf(job.id).length) { NB.toast('아직 생성된 이미지가 없어요'); return }
                NB.resultWindow({ jobId: job.id })
            }
            const remove = () => {
                const dropped = factory.drop()
                if (dropped.length) NB.toast(`작업 ${NB.count(dropped.length)}건을 제거했어요`, () => store.restoreJobs(dropped))
            }
            // 0.9초 내에 숫자를 연속 입력하면 다자리 정수로 처리한다(1, 2 → 12). 커서가 이동하면 새 입력으로 시작하며, 0 단독 입력은 작업 제거다.
            let typed = ''
            let typedAt = 0
            let typedOn = ''
            const digit = key => {
                const now = Date.now()
                const on = JSON.stringify([state.view, state.row, state.column, state.anchor, state.at, state.from])
                typed = now - typedAt < 900 && on === typedOn ? (typed + key).slice(-4) : key
                typedAt = now
                typedOn = on
                // 0을 단독으로 입력했을 때만 제거한다(연속 입력 끝이 0000이 됐다고 제거하지 않음).
                if (typed === '0') { typed = ''; remove(); return }
                if (!Number(typed)) return
                if (!factory.fill(Number(typed))) NB.toast('선택한 셀이 없어요')
            }
            const arrow = (key, extend) => factory.move(key.endsWith('Down') ? 1 : key.endsWith('Up') ? -1 : 0, key.endsWith('Right') ? 1 : key.endsWith('Left') ? -1 : 0, extend)
            const cycle = (list, now) => list[(list.indexOf(now) + 1) % list.length]
            const retry = () => { NB.toast(factory.retry() ? '오류 작업을 다시 대기열에 넣었어요' : '선택한 항목 중 오류 상태인 작업이 없어요') }

            NB.on('job-pick', (key, cell, event) => { const [sceneId, characterId] = split(key); factory.pick(sceneId, characterId, event?.shiftKey) })
            NB.on('job-row', (id, row, event) => factory.pickJob(id, event?.shiftKey))
            NB.on('job-view', key => view(jobAt(key)))
            // 작업이 없으면 안내가 항상 표시되고, 작업이 있을 때는 도움말 버튼·F1로 토글한다.
            const toggleHelp = () => { if (empty()) { NB.toast('작업이 없을 때는 안내가 항상 표시돼요'); return } help = !help; store.touch('factory', 'legend') }
            NB.on('jobs-help', toggleHelp)
            NB.on('jobs-view', key => factory.setView(key))
            NB.on('jobs-filter', key => factory.setFilter(key))
            // 설정 블록의 '선택한 작업' 액션 버튼에서 호출한다.
            NB.on('jobs-open', () => view(factory.pickedJobs().find(job => store.shotsOf(job.id).length) ?? factory.pickedJobs()[0]))
            NB.on('jobs-retry', retry)
            NB.on('jobs-drop', remove)
            NB.bind('jobs', [
                { on: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], caps: ['방향키'], label: '이동', run: (event, key) => arrow(key, false) },
                { on: ['Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift+방향키'], label: '범위 선택', run: (event, key) => arrow(key, true) },
                { on: 'Ctrl+A', label: '전체 선택', run: () => factory.pickAll() },
                { on: /^\d$/, caps: ['숫자'], label: '장수 입력', run: (event, key) => digit(key) },
                { on: 'Space', label: '추가·제거', run: () => { const dropped = factory.toggle(); if (dropped.length) NB.toast(`작업 ${NB.count(dropped.length)}건을 제거했어요`, () => store.restoreJobs(dropped)) } },
                { on: ['Delete', 'Backspace'], run: remove },
                { on: 'Enter', run: () => view(factory.pickedJobs().find(job => store.shotsOf(job.id).length) ?? factory.pickedJobs()[0]) },
                { on: 'R', run: retry },
                { on: 'Shift+R', run: () => { const count = store.retryJobs(); NB.toast(count ? `오류 작업 ${NB.count(count)}건을 다시 대기열에 넣었어요` : '오류 상태인 작업이 없어요') } },
                { on: 'F2', run: () => { if (!factory.pickedJobs().length) { NB.toast('작업이 있는 셀을 선택해 주세요'); return } factory.want('extra'); NB.go('runset') } },
                { on: 'V', run: () => factory.setView(cycle(VIEWS.map(([key]) => key), state.view)) },
                { on: 'F', run: () => factory.setFilter(state.view === 'list' ? cycle(factory.FILTERS, state.filter) : state.filter) },
                { on: ['F1', 'Shift+/'], run: toggleHelp },
                { on: 'Escape', caps: ['Esc'], label: '표로 돌아가기', when: () => help && !empty(), run: toggleHelp },
                { on: 'Escape', caps: ['Esc'], label: '시트 닫기', when: () => store.session.sheet.open, run: () => store.closeSheet() },
                // 목록 보기에서 대기 중인 작업 순서를 수동으로 변경한다(변경 시 실행 순서가 '수동'으로 전환됨).
                { on: ['Ctrl+ArrowUp', 'Ctrl+ArrowDown'], when: () => state.view === 'list', run: (event, key) => {
                    const job = factory.listJobs()[state.at]
                    if (job && store.moveJob(job.id, key.endsWith('Down') ? 1 : -1)) factory.focusJob(job.id); else NB.toast('대기 중인 작업끼리만 순서를 바꿀 수 있어요')
                } },
            ])
            store.watch(['queue', 'results', 'factory', 'data', 'zone', 'page'], draw)
        },
    }
})(window.NB)
