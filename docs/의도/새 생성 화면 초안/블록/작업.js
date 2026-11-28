// 작업: 대기열을 크게 보는 자리. 표(씬이 행, 캐릭터가 열, 칸의 숫자가 장수)로 짜고, 같은 표에서 도는 것을 지켜보고, 결과를 고른다.
// 보기는 셋이다. 표: 숫자와 진행. 그림: 같은 표에 칸마다 마지막 이미지. 목록: 도는 순서대로 한 줄에 한 작업(상태, 폴더, 오류 글).
// 작업이 하나도 없으면 표 자리에 생산하는 순서를 적은 설명서가 놓인다. 작업이 생기면 사라지고, 제목 옆의 물음표(F1)로 언제든 다시 본다.
// 커서와 고른 칸은 생산 상태.js가 맡고, 설정 블록과 결과 창이 같은 것을 본다. 이 블록을 빼면 생산 화면의 기본 자리가 없어지므로 화면째 뺀다.
;(NB => {
    const { $, esc, icon } = NB
    const VIEWS = [['table', '표'], ['thumbs', '그림'], ['list', '목록']]
    const FILTERS = { all: '전부', left: '남은 것', error: '오류', done: '끝난 것' }
    const STATES = { wait: '대기', run: '만드는 중', done: '끝남', error: '오류' }
    const tail = path => path.split('/').slice(-2).join('\\')
    const k = (...keys) => NB.kbd(...keys)
    // 설명서: 사용자가 대량 생산을 하는 순서 그대로다. 단계마다 어디서(블록과 그 키) 무엇을 누르는지 적는다.
    const GUIDE = [
        ['캐릭터를 골라요', () => `재료${k('Alt+A')}의 <em>1 캐릭터</em>에서${k('↑', '↓')}로 옮기고${k('Space')}로 골라요. 고른 캐릭터마다 표에 열이 하나 생겨요.`],
        ['씬을 골라요', () => `${k('Tab')}으로 <em>2 씬</em>으로 넘어가 같은 방법으로 골라요. 씬은 표의 행이 되고, 고른 씬과 고른 캐릭터가 만나는 칸마다 작업이 채워져요.
            채워지는 장수는 재료 제목 옆의 <em>고르면 N장씩</em>이고, 재료에서 숫자를 치면 바뀌어요. 캐릭터 없이 씬만 고르면 씬에 이어 둔 캐릭터 그대로(<em>씬 그대로</em> 열) 들어가요.`],
        ['작업마다 장수를 정해요', () => `표${k('Alt+Z')}에서 방향키로 칸을 옮기고 숫자를 치면 그 칸의 장수가 돼요. 여러 칸은${k('Shift+방향키')}, 씬·캐릭터 이름 칸에 가면 그 줄 전부, 전부는${k('Ctrl+A')}로 잡아요.
            빈칸에 작업 넣기는${k('Space')}, 빼기는${k('Delete')}예요.`],
        ['폴더, 레퍼런스, 쉬는 시간을 정해요', () => `설정${k('Alt+S')}에서 정해요. 고른 작업의 저장 폴더와 그 작업에만 덧붙일 프롬프트, 캐릭터마다의 레퍼런스, 도는 순서, 장 사이 쉬기(고정·랜덤), 오류가 났을 때 할 일이 있어요.
            이미지 세팅과 시드는 편집 시트${k('Alt+C')}의 것을 그대로 써요.`],
        ['돌려요', () => `시작은${k('Ctrl+Enter')}, 멈춤은${k('Ctrl+.')}이에요. 멈춰도 남은 작업은 그대로 있고, 다시 시작하면 이어서 돌아요.
            칸의 <em>3/20</em>은 만드는 중, <em>✓</em>는 끝남, 붉은 칸은 오류예요. 아래 진행${k('Alt+V')}에 전체 장수와 남은 시간이 보여요.`],
        ['결과를 보고 잘못 나온 것만 다시 뽑아요', () => `칸에서${k('Enter')}를 누르면 결과가 크게 떠요. 장은${k('←', '→')}, 작업은${k('↑', '↓')}로 넘기고, 못 쓸 장에서${k('X')}를 누르면 그만큼 다시 뽑혀요.
            프롬프트를 고쳐야 하면 이 작업만 덧붙이기${k('F2')}, 그 씬의 작업 전부는 씬 편집${k('Alt+C')}이에요. 오류 난 작업은${k('R')}, 오류 전부는${k('Shift+R')}로 다시 대기에 넣어요.`],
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
            let help = false    // 작업이 있는데도 설명서를 펴 두었는가
            const empty = () => !store.session.queue.items.length && !store.planRows().length
            const guide = () => `<div class="jobs-guide"><h3>대량 생산은 이 순서로 해요</h3><ol>${GUIDE.map(([title, text]) => `<li><b>${title}</b><p>${text()}</p></li>`).join('')}</ol>
                <p class="none">${empty() ? `작업이 생기면 이 글은 사라져요. 다시 보려면 제목 옆의 물음표${k('F1')}` : `표로 돌아가기${k('Esc')}`}</p></div>`

            const amount = job => job.state === 'error' ? `오류<small>${job.done}/${job.count}</small>`
                : job.state === 'done' ? `${icon('check')}${NB.count(job.count)}`
                : job.done || job.state === 'run' ? `${job.done}/${NB.count(job.count)}`
                : NB.count(job.count)
            const drawHead = () => {
                const counts = Object.fromEntries(factory.FILTERS.map(key => [key, 0]))
                for (const job of store.session.queue.items) { counts.all++; counts[job.state === 'run' || job.state === 'wait' ? 'left' : job.state]++ }
                // 재료와 설정이 접히는 창 크기에서는 그 블록을 여는 버튼이 제목 옆에 나온다(배치.css).
                const open = (name, label) => `<button type="button" tabindex="-1" class="act jobs-open" data-do="go" data-arg="${name}">${label}${NB.zoneKey(name, false)}</button>`
                head.innerHTML = `<div class="zone-head"><b>작업</b>${NB.zoneKey('jobs')}
                        <button type="button" tabindex="-1" class="act jobs-help" data-do="jobs-help" data-keep-focus ${help || empty() ? 'data-current' : ''}>${icon('help', '생산하는 순서 보기')}<kbd data-zone-only="jobs">F1</kbd></button></div>${open('mats', '재료')}${open('runset', '설정')}
                    <div class="switch jobs-filter">${factory.FILTERS.map(key =>
                        `<button type="button" tabindex="-1" data-do="jobs-filter" data-arg="${key}" data-keep-focus data-filter="${key}" ${state.view === 'list' && state.filter === key ? 'data-current' : ''}>${FILTERS[key]} ${NB.count(counts[key])}</button>`).join('')}<kbd data-zone-only="jobs">F</kbd></div>
                    <div class="switch jobs-view">${VIEWS.map(([key, label]) =>
                        `<button type="button" tabindex="-1" data-do="jobs-view" data-arg="${key}" data-keep-focus ${state.view === key ? 'data-current' : ''}>${label}</button>`).join('')}${icon('swap')}<kbd data-zone-only="jobs">V</kbd></div>`
            }
            const drawTable = (thumbs, focused) => {
                const rows = store.planRows()
                const columns = store.planColumns()
                if (!rows.length) return `<p class="none jobs-empty">재료에서 캐릭터와 씬을 고르면 작업이 채워져요 ${NB.kbd('Alt+A')}<br>이미지 화면에서 대기열에 올린 씬도 여기에 놓여요</p>`
                const picked = new Set(factory.picked().map(entry => `${entry.sceneId}|${entry.characterId ?? '~'}`))
                const at = (row, column) => focused && row === state.row && column === state.column ? 'data-cursor' : ''
                const headCell = (key, row, column, html, title = '') =>
                    `<div class="cell head ${row >= 0 ? 'side' : column >= 0 ? 'top' : 'top side'}" data-do="job-pick" data-arg="${key}" ${title ? `title="${esc(title)}"` : ''} ${at(row, column)}>${html}</div>`
                const top = headCell('|', -1, -1, '<small>씬 ＼ 캐릭터</small>') + columns.map((character, column) => headCell(`|${character?.id ?? '~'}`, -1, column,
                    character ? `<b>${esc(character.name)}</b><small>${character.precise ? `Precise ${character.preciseStrength ?? 0.6}` : ''}</small>` : '<b>씬 그대로</b><small>이어 둔 캐릭터</small>')).join('')
                const lines = rows.map((entry, row) => headCell(`${entry.id}|`, row, -1,
                    `<b>${esc(entry.name)}</b><small>${esc([...store.presetsOf(entry).map(preset => preset.name), tail(entry.folder)].join(' · '))}</small>`, entry.folder.replaceAll('/', '\\'))
                    + columns.map((character, column) => {
                        const key = `${entry.id}|${character?.id ?? '~'}`
                        const job = store.jobOf(entry.id, character?.id ?? null)
                        const shot = thumbs && job ? store.shotsOf(job.id).findLast(result => !result.bad) : null
                        const marks = job ? `${job.extra.trim() ? '<i title="이 작업에만 덧붙인 프롬프트가 있어요">＋</i>' : ''}${job.folder ? `<i title="${esc(job.folder.replaceAll('/', '\\'))}">${icon('folder')}</i>` : ''}` : ''
                        return `<div class="cell" data-do="job-pick" data-dbl="job-view" data-arg="${key}" data-state="${job?.state ?? 'none'}" ${picked.has(key) ? 'data-picked' : ''} ${at(row, column)}
                            ${job ? `style="--part:${Math.min(1, job.done / job.count)}"` : ''} ${job?.error ? `title="${esc(job.error)}"` : ''}>${shot ? `<img src="${shot.image}" alt="">` : ''}<span>${job ? amount(job) : '·'}</span>${marks ? `<em>${marks}</em>` : ''}</div>`
                    }).join('')).join('')
                return `<div class="jobs-grid" ${thumbs ? 'data-thumbs' : ''} style="--columns:${columns.length}">${top}${lines}</div>`
            }
            const drawList = focused => {
                const jobs = factory.listJobs()
                if (!jobs.length) return `<p class="none jobs-empty">${state.filter === 'all' ? '작업이 없어요' : `${FILTERS[state.filter]}에 드는 작업이 없어요`}</p>`
                const picked = new Set(factory.pickedJobs().map(job => job.id))
                const order = new Map(store.session.queue.items.map((job, index) => [job.id, index + 1]))
                return `<div class="jobs-rows"><div class="job-row head"><i>순서</i><b>작업</b><span>상태</span><span>장수</span><span>폴더</span><small>오류 · 덧붙임</small></div>${jobs.map((job, index) =>
                    `<div class="job-row" data-do="job-row" data-dbl="job-view" data-arg="${job.id}" data-state="${job.state}" ${picked.has(job.id) ? 'data-picked' : ''} ${focused && index === state.at ? 'data-cursor' : ''} style="--part:${Math.min(1, job.done / job.count)}">
                        <i>${order.get(job.id)}</i><b>${esc(store.jobName(job))}</b><span class="job-state">${STATES[job.state]}</span><span class="job-count">${job.done}/${NB.count(job.count)}</span>
                        <span class="job-folder" title="${esc(store.jobFolder(job).replaceAll('/', '\\'))}">${esc(tail(store.jobFolder(job)))}</span><small>${esc(job.error || job.extra)}</small></div>`).join('')}</div>`
            }
            const draw = topics => {
                if (store.session.page !== 'production') return
                drawHead()
                const focused = document.activeElement === el
                const [left, top] = [body.scrollLeft, body.scrollTop]
                body.innerHTML = help || empty() ? guide() : state.view === 'list' ? drawList(focused) : drawTable(state.view === 'thumbs', focused)
                Object.assign(body, { scrollLeft: left, scrollTop: top })
                // 작업이 도는 동안에도 보던 자리가 움직이지 않게, 커서가 옮겨 갔을 때만 따라간다.
                if (['factory', 'zone', 'page'].some(topic => topics.has(topic))) $('[data-cursor]', body)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }

            // ---- 동작 ---------------------------------------------------------
            const split = key => { const [sceneId, characterId] = key.split('|'); return [sceneId, characterId === '~' ? null : characterId] }
            const jobAt = key => /\|/.test(key) ? store.jobOf(...split(key)) : store.session.queue.items.find(job => job.id === key)
            const view = job => {
                if (!job || !store.shotsOf(job.id).length) { NB.toast('아직 만든 이미지가 없어요'); return }
                NB.resultWindow({ jobId: job.id })
            }
            const remove = () => {
                const dropped = factory.drop()
                if (dropped.length) NB.toast(`${NB.count(dropped.length)}작업을 뺐어요`, () => store.restoreJobs(dropped))
            }
            // 숫자를 이어 치면 한 수로 읽는다(1, 2 → 12). 그사이 커서를 옮겼으면 새 수다. 0만 치면 뺀다.
            let typed = ''
            let typedAt = 0
            let typedOn = ''
            const digit = key => {
                const now = Date.now()
                const on = JSON.stringify([state.view, state.row, state.column, state.anchor, state.at, state.from])
                typed = now - typedAt < 900 && on === typedOn ? (typed + key).slice(-4) : key
                typedAt = now
                typedOn = on
                // 0 하나만 쳤을 때만 뺀다(이어 친 끝이 0000이 되었다고 빼지 않는다).
                if (typed === '0') { typed = ''; remove(); return }
                if (!Number(typed)) return
                if (!factory.fill(Number(typed))) NB.toast('고른 칸이 없어요')
            }
            const arrow = (key, extend) => factory.move(key.endsWith('Down') ? 1 : key.endsWith('Up') ? -1 : 0, key.endsWith('Right') ? 1 : key.endsWith('Left') ? -1 : 0, extend)
            const cycle = (list, now) => list[(list.indexOf(now) + 1) % list.length]
            const retry = () => { NB.toast(factory.retry() ? '오류 난 작업을 다시 대기에 넣었어요' : '고른 것 가운데 오류 난 작업이 없어요') }

            NB.on('job-pick', (key, cell, event) => { const [sceneId, characterId] = split(key); factory.pick(sceneId, characterId, event?.shiftKey) })
            NB.on('job-row', (id, row, event) => factory.pickJob(id, event?.shiftKey))
            NB.on('job-view', key => view(jobAt(key)))
            // 설명서는 작업이 없으면 늘 보이고, 작업이 있을 때는 물음표로 폈다 접는다(다시 누르면 닫힌다).
            const toggleHelp = () => { if (empty()) { NB.toast('작업이 없는 동안에는 설명서가 늘 보여요'); return } help = !help; store.touch('factory', 'legend') }
            NB.on('jobs-help', toggleHelp)
            NB.on('jobs-view', key => factory.setView(key))
            NB.on('jobs-filter', key => factory.setFilter(key))
            // 설정 블록의 '고른 작업' 버튼들이 누르는 것.
            NB.on('jobs-open', () => view(factory.pickedJobs().find(job => store.shotsOf(job.id).length) ?? factory.pickedJobs()[0]))
            NB.on('jobs-retry', retry)
            NB.on('jobs-drop', remove)
            NB.bind('jobs', [
                { on: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], caps: ['방향키'], label: '옮기기', run: (event, key) => arrow(key, false) },
                { on: ['Shift+ArrowUp', 'Shift+ArrowDown', 'Shift+ArrowLeft', 'Shift+ArrowRight'], caps: ['Shift+방향키'], label: '여러 칸', run: (event, key) => arrow(key, true) },
                { on: 'Ctrl+A', label: '전부', run: () => factory.pickAll() },
                { on: /^\d$/, caps: ['숫자'], label: '장수', run: (event, key) => digit(key) },
                { on: 'Space', label: '넣기·빼기', run: () => { const dropped = factory.toggle(); if (dropped.length) NB.toast(`${NB.count(dropped.length)}작업을 뺐어요`, () => store.restoreJobs(dropped)) } },
                { on: ['Delete', 'Backspace'], run: remove },
                { on: 'Enter', run: () => view(factory.pickedJobs().find(job => store.shotsOf(job.id).length) ?? factory.pickedJobs()[0]) },
                { on: 'R', run: retry },
                { on: 'Shift+R', run: () => { const count = store.retryJobs(); NB.toast(count ? `오류 난 ${NB.count(count)}작업을 다시 대기에 넣었어요` : '오류 난 작업이 없어요') } },
                { on: 'F2', run: () => { if (!factory.pickedJobs().length) { NB.toast('작업이 있는 칸을 골라 주세요'); return } factory.want('extra'); NB.go('runset') } },
                { on: 'V', run: () => factory.setView(cycle(VIEWS.map(([key]) => key), state.view)) },
                { on: 'F', run: () => factory.setFilter(state.view === 'list' ? cycle(factory.FILTERS, state.filter) : state.filter) },
                { on: ['F1', 'Shift+/'], run: toggleHelp },
                { on: 'Escape', caps: ['Esc'], label: '표로 돌아가기', when: () => help && !empty(), run: toggleHelp },
                { on: 'Escape', caps: ['Esc'], label: '시트 닫기', when: () => store.session.sheet.open, run: () => store.closeSheet() },
                // 목록에서 순서를 손으로 바꾼다. 바꾸면 실행 규칙의 순서가 '손으로'가 된다.
                { on: ['Ctrl+ArrowUp', 'Ctrl+ArrowDown'], when: () => state.view === 'list', run: (event, key) => {
                    const job = factory.listJobs()[state.at]
                    if (job && store.moveJob(job.id, key.endsWith('Down') ? 1 : -1)) factory.focusJob(job.id); else NB.toast('기다리는 작업끼리만 순서를 바꿔요')
                } },
            ])
            store.watch(['queue', 'results', 'factory', 'data', 'zone', 'page'], draw)
        },
    }
})(window.NB)
