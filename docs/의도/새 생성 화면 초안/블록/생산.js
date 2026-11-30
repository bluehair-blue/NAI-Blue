// 생산 팝업: 이미지 화면의 폴더·갤러리 자리 위에 가운데 크게 뜨는 창(Alt+V, 같은 키와 Esc로 닫힘). 자리는 바탕/배치.css가 잡는다.
// 두 보기를 오간다(store.session.production.view).
//   plan(세팅): 왼쪽 씬 목록에서 씬을 고르고, 오른쪽 캐릭터 칩(폴더별)을 켜면 고른 씬 전부 × 그 캐릭터가 대기열에 들어간다.
//              위쪽 식 한 줄이 규모를, 그 아래 한 줄이 실행 규칙을 보이고 F4로 펼쳐 고친다. F2는 이 조합에만 쓰는 값.
//   run(진행): 씬 × 캐릭터를 글자 없는 칸으로 그려 대기·생성 중·완료·오류를 보이고, 오류 목록과 방금 만든 이미지를 둔다.
// 저장소(NB.store)의 대기열 액션만 부르고 다른 블록은 부르지 않는다. 씬·캐릭터 고치기는 편집 자리(editor, character-sheet)로 넘긴다.
// 대기열이 바뀔 때마다(이미지 한 장마다) 전체를 다시 그리지 않고 칩·줄·칸의 속성과 식 한 줄만 고친다(paint).
;(NB => {
    const { $, $$, esc, icon } = NB
    const ORDER = [['character', '캐릭터별'], ['scene', '씬별'], ['manual', '수동']]
    const DELAY = [['none', '없음'], ['fixed', '고정'], ['random', '랜덤']]
    const SUB = [['none', '없음'], ['character', '캐릭터 이름'], ['scene', '씬 이름']]
    const FILL = [['add', '그대로 더하기'], ['fill', '빼고 채우기']]
    const SAME = 'same'         // `씬 그대로` 칩의 키(characterId null)
    const FACE_DELAY = 200      // 마우스가 칩에 머문 뒤 대표 이미지를 띄우기까지(ms)
    const SHOTS = 8

    NB.blocks.production = {
        mount(el) {
            const store = NB.store
            const prod = store.session.production
            const queue = store.session.queue
            let back = 'gallery'
            // 팝업 안에서만 쓰는 고르기·커서 상태. picked는 고른 씬, side는 커서가 있는 열, chip은 칩 열의 커서(SAME | 'folder:이름' | 캐릭터 id),
            // rules는 실행 규칙을 펼쳤는지, area·cell·error·shot은 진행 보기의 커서다.
            const ui = { picked: new Set(), anchor: '', side: 'scene', scene: '', chip: SAME, rules: false, area: 'cells', cell: '', error: '', shot: 0 }
            let built = ''          // 지금 그려 둔 틀의 서명(보기와 씬·캐릭터 목록). 같으면 다시 만들지 않고 paint만 한다.

            NB.zone({
                name: 'production', title: '생산', letter: 'V', el: () => el,
                focus() {
                    if (!prod.open) open()
                    // 열린 상태로 그려진 뒤에야 포커스를 받을 수 있다. 편집에서 Esc로 돌아올 때는 커서가 그대로라 방금 있던 줄이나 칩에 선다.
                    store.flush()
                    ui.rules = false
                    el.focus()
                    paint()
                },
                leave: () => close(),
            })
            const open = () => {
                back = NB.currentZone() || 'gallery'
                // 갤러리에서 고른 씬(끝나지 않은 작업이 있는 씬)을 고른 상태로 들인다.
                const queued = scenes().filter(entry => store.unfinished().some(job => job.sceneId === entry.id)).map(entry => entry.id)
                ui.picked = new Set(queued)
                ui.scene = queued.includes(store.db.sceneId) ? store.db.sceneId : queued[0] ?? store.db.sceneId
                ui.anchor = ui.scene
                Object.assign(ui, { side: 'scene', rules: false })
                if (!queue.items.length && prod.view === 'run') store.setProductionView('plan')
                built = ''
                store.openProduction()
            }
            const close = () => {
                hideFace()
                store.closeProduction()
                store.flush()
                if (!NB.go(back)) NB.goHome()
            }

            // ---- 읽기 ------------------------------------------------------------
            /** Scenes grouped by folder, in the order their folders first appear. */
            const scenes = () => {
                const folders = [...new Set(store.db.scenes.map(entry => entry.folder))]
                return [...store.db.scenes].sort((a, b) => folders.indexOf(a.folder) - folders.indexOf(b.folder))
            }
            const charFolders = () => {
                const groups = new Map()
                for (const character of store.db.characters) {
                    const folder = character.folder || store.NO_FOLDER
                    if (!groups.has(folder)) groups.set(folder, [])
                    groups.get(folder).push(character)
                }
                return [...groups]
            }
            const leaf = path => path.split('/').at(-1)
            /** The scenes a chip toggles: the picked ones, or the scene under the cursor when none is picked. */
            const targets = () => {
                const ids = scenes().map(entry => entry.id)
                const picked = ids.filter(id => ui.picked.has(id))
                return picked.length ? picked : ids.includes(ui.scene) ? [ui.scene] : []
            }
            const characterOfKey = key => key === SAME ? null : key
            const stateOf = key => {
                const ids = targets()
                if (!ids.length) return ''
                return key.startsWith('folder:') ? store.folderPairState(ids, key.slice(7)) : store.pairState(ids, characterOfKey(key))
            }
            /** True when a pair of the target scenes makes a different count than the default, or has its own prompt or folder. */
            const ownValues = characterId => targets().some(id => {
                const job = store.jobOf(id, characterId)
                return job && job.state !== 'done' && (job.extra.trim() || job.folder !== null || job.count !== Number(store.db.count))
            })
            const hasPresets = entry => store.presetsOf(entry).some(Boolean)

            // ---- 틀 그리기 ---------------------------------------------------------
            const kbd = key => `<kbd data-zone-only="production">${key}</kbd>`
            const viewSwitch = () => `<div class="switch prod-view">
                <button type="button" tabindex="-1" data-do="prod-view" data-arg="plan" data-keep-focus ${prod.view === 'plan' ? 'data-current' : ''}>세팅</button>
                <button type="button" tabindex="-1" data-do="prod-view" data-arg="run" data-keep-focus ${prod.view === 'run' ? 'data-current' : ''}>진행</button>${icon('swap')}${kbd('V')}</div>`
            const head = extra => `<div class="prod-head"><span class="zone-head"><b>생산</b>${NB.zoneKey('production')}</span>
                <p class="prod-formula" data-formula></p>${extra}<span class="prod-grow"></span>${viewSwitch()}<span class="prod-go" data-go></span>
                <button type="button" tabindex="-1" class="act" data-do="production-close" data-keep-focus>닫기${kbd('Esc')}</button></div>`
            const face = (character, size = '') => character.cover
                ? `<img class="prod-face ${size}" src="${character.cover}" alt="">`
                : `<i class="prod-face none ${size}" aria-hidden="true">${esc([...character.name][0] ?? '?')}</i>`
            const presetMark = label => `<span class="prod-preset">${icon('list', label)}</span>`
            const sceneRows = () => {
                let folder = null
                return scenes().map(entry => {
                    const heading = entry.folder !== folder ? `<p class="prod-group" title="${esc((folder = entry.folder).replaceAll('/', '\\'))}">${icon('folder')}${esc(leaf(entry.folder))}</p>` : ''
                    return `${heading}<div class="prod-row" data-do="prod-scene" data-arg="${entry.id}" data-scene="${entry.id}">
                        <button type="button" tabindex="-1" class="prod-check" data-do="prod-pick" data-arg="${entry.id}" data-keep-focus aria-label="고르기">${icon('check')}</button>
                        <b>${esc(entry.name)}</b>${hasPresets(entry) ? presetMark('프리셋이 붙은 씬') : ''}<span class="prod-sum" data-sum></span>
                        <button type="button" tabindex="-1" class="icon-btn prod-tool" data-do="prod-edit-scene" data-arg="${entry.id}" data-keep-focus>${icon('pencil', '이 씬 고치기 (Enter)')}</button></div>`
                }).join('')
            }
            const chipTools = key => `<span class="prod-tools">
                <button type="button" tabindex="-1" class="icon-btn" data-do="prod-edit-chip" data-arg="${key}" data-keep-focus>${icon('pencil', '고치기 (Enter)')}</button>
                <button type="button" tabindex="-1" class="icon-btn" data-do="prod-pair" data-arg="${key}" data-keep-focus>${icon('gear', '이 조합에만 쓰는 값 (F2)')}</button></span>`
            const chips = () => `<div class="prod-chips prod-same-row"><div class="prod-chip prod-same" data-do="prod-chip" data-arg="${SAME}" data-chip="${SAME}">
                    <b>씬 그대로</b><i class="prod-own" aria-label="이 조합에만 다른 값"></i>${chipTools(SAME)}</div></div>`
                + charFolders().map(([folder, list]) => `<div class="prod-folder" data-do="prod-chip" data-arg="folder:${esc(folder)}" data-chip="folder:${esc(folder)}">
                    <i class="prod-dot" aria-hidden="true"></i><b>${esc(folder)}</b><span class="prod-count" data-count></span></div>
                    <div class="prod-chips">${list.map(character => `<div class="prod-chip" data-do="prod-chip" data-arg="${character.id}" data-chip="${character.id}" title="${esc(character.name)}">
                        ${face(character)}<b>${esc(character.name)}</b>${hasPresets(character) ? presetMark('프리셋이 붙은 캐릭터') : ''}<i class="prod-own" aria-label="이 조합에만 다른 값"></i>${chipTools(character.id)}</div>`).join('')}</div>`).join('')
            const choice = (name, options) => `<div class="switch prod-choice" tabindex="-1" data-choice="${name}" data-rule-control>${options.map(([key, text]) =>
                `<button type="button" tabindex="-1" data-do="prod-rule" data-arg="${name}:${key}" data-keep-focus>${text}</button>`).join('')}</div>`
            const number = (name, label) => `<input class="prod-num" data-rule="${name}" data-rule-control inputmode="numeric" spellcheck="false" aria-label="${label}">`
            const rulesPanel = () => `<div class="prod-rules" data-rules ${ui.rules ? '' : 'hidden'}>
                <div class="prod-rule-row"><span class="label">기본 장수</span>${number('count', '기본 장수')}<span class="none">장 · 칩을 켤 때 넣는 장수</span></div>
                <div class="prod-rule-row"><span class="label">실행 순서</span>${choice('order', ORDER)}</div>
                <div class="prod-rule-row"><span class="label">이미지 간 대기</span>${choice('delay', DELAY)}
                    <span class="prod-inline" data-delay="fixed">${number('fixed', '고정 대기 초')}<span class="none">초</span></span>
                    <span class="prod-inline" data-delay="random">${number('min', '최소 대기 초')}<span class="none">~</span>${number('max', '최대 대기 초')}<span class="none">초</span></span></div>
                <div class="prod-rule-row"><span class="label">오류 처리</span><span class="none">작업당 재시도</span>${number('retry', '작업당 재시도 횟수')}<span class="none">회 · 연속</span>${number('streak', '연속 오류 횟수')}<span class="none">회면 일시정지</span></div>
                <div class="prod-rule-row"><span class="label">저장 하위 폴더</span>${choice('sub', SUB)}</div>
                <div class="prod-rule-row"><span class="label">이미 있는 장수</span>${choice('fill', FILL)}</div></div>`
            const chipKey = `<span class="prod-key"><i class="prod-chip-mini" data-state="all"></i>고른 씬 전부에</span>
                <span class="prod-key"><i class="prod-chip-mini" data-state="some"></i>일부에만</span>
                <span class="prod-key"><i class="prod-chip-mini"></i>없음</span>
                <span class="prod-key">${presetMark('')}프리셋이 붙은 씬·캐릭터</span>
                <span class="prod-key"><i class="prod-own" style="display:inline-block"></i>이 조합에만 다른 값</span>`
            const planHtml = () => `${head('')}
                <div class="prod-rule"><span class="label">실행 규칙</span><span class="prod-rule-sum" data-rule-sum></span>
                    <button type="button" tabindex="-1" class="act" data-do="prod-rules" data-keep-focus data-rules-btn>바꾸기${kbd('F4')}</button></div>
                <div class="prod-body"><div class="prod-cols" data-cols>
                    <section class="prod-col prod-scenes"><h4 class="prod-col-head">씬<em data-picked-count></em></h4><div class="prod-list" data-list="scene">${sceneRows()}</div></section>
                    <section class="prod-col prod-chars"><h4 class="prod-col-head">바꿔 넣을 캐릭터<em data-char-count></em></h4><div class="prod-list" data-list="char">${chips()}</div></section>
                    <svg class="prod-lines" data-lines aria-hidden="true"></svg></div>${rulesPanel()}</div>
                <div class="prod-foot">${chipKey}</div>`

            // 진행 보기의 칸: 행은 작업이 있는 씬, 열은 작업이 있는 캐릭터(씬 그대로가 맨 앞). 한 칸이 작업 하나다.
            let grid = { rows: [], columns: [], cells: new Map(), seen: new Map() }
            const runAxes = () => {
                const sceneIds = new Set(queue.items.map(job => job.sceneId))
                const characterIds = new Set(queue.items.map(job => job.characterId))
                const known = scenes().filter(entry => sceneIds.has(entry.id)).map(entry => entry.id)
                const swaps = store.db.characters.filter(entry => characterIds.has(entry.id)).map(entry => entry.id)
                // 지워진 씬·캐릭터의 작업도 칸을 둔다(그 작업은 실행하면 오류가 되므로 보여야 한다).
                const rows = [...known, ...[...sceneIds].filter(id => !known.includes(id))]
                const columns = [...characterIds.has(null) ? [null] : [], ...swaps, ...[...characterIds].filter(id => id && !swaps.includes(id))]
                return { rows, columns }
            }
            const pairName = (sceneId, characterId) => `${store.sceneOf(sceneId)?.name ?? '삭제된 씬'} × ${characterId ? store.characterOf(characterId)?.name ?? '삭제된 캐릭터' : '씬 그대로'}`
            const runHtml = () => {
                const { rows, columns } = runAxes()
                grid = { rows, columns, cells: new Map(), seen: new Map() }
                const heat = rows.length ? `<div class="prod-heat" data-heat style="grid-template-columns:minmax(72px, 150px) repeat(${columns.length}, minmax(8px, 36px))">${rows.map(sceneId =>
                    `<span class="prod-heat-name" title="${esc(store.sceneOf(sceneId)?.name ?? '')}">${esc(store.sceneOf(sceneId)?.name ?? '삭제된 씬')}</span>${columns.map(characterId => {
                        const job = store.jobOf(sceneId, characterId)
                        return `<i class="prod-cell" data-do="prod-cell" data-arg="${sceneId}|${characterId ?? ''}" data-cell="${sceneId}|${characterId ?? ''}" ${job ? `data-job="${job.id}"` : 'data-st="none"'} title="${esc(pairName(sceneId, characterId))}"></i>`
                    }).join('')}`).join('')}</div>` : '<p class="none prod-empty">대기열에 작업이 없어요 · 세팅 보기에서 씬과 캐릭터를 골라 주세요</p>'
                return `${head('<span class="prod-bar"><i data-bar></i></span>')}
                    <div class="prod-body prod-run">
                        <section class="prod-col prod-progress"><h4 class="prod-col-head">진행<em>칸 하나가 씬 × 캐릭터 한 쌍</em></h4><div data-area="cells">${heat}</div>
                            <p class="prod-status" data-status></p>
                            <p class="prod-legend-keys"><span class="prod-key"><i class="prod-cell" data-st="done"></i>완료</span><span class="prod-key"><i class="prod-cell" data-st="run" style="--p:.5"></i>생성 중</span>
                                <span class="prod-key"><i class="prod-cell" data-st="wait"></i>대기</span><span class="prod-key"><i class="prod-cell" data-st="error"></i>오류</span><span class="none">칸의 채움이 만든 장수예요</span></p>
                            <h4 class="prod-col-head prod-shots-head">방금 만든 이미지</h4><div class="prod-shots" data-shots data-area="shots"></div></section>
                        <section class="prod-col prod-errors" data-area="errors"><h4 class="prod-col-head">오류<em data-error-count></em>
                            <button type="button" tabindex="-1" class="act" data-do="prod-retry-all" data-keep-focus>전부 다시 시도${kbd('Shift+R')}</button></h4><div class="prod-list" data-errors></div></section></div>
                    <div class="prod-foot"><span class="none">팝업을 닫아도 생산은 계속되고, 아래 대기열 바에 진행이 보여요</span></div>`
            }
            const signature = () => prod.view === 'run'
                ? `run|${queue.items.map(job => `${job.id}:${job.sceneId}|${job.characterId}`).sort().join(',')}|${store.db.scenes.map(entry => `${entry.name}:${entry.folder}`).join(',')}|${store.db.characters.map(entry => entry.name).join(',')}`
                : `plan|${store.db.scenes.map(entry => `${entry.id}:${entry.name}:${entry.folder}:${hasPresets(entry)}`).join(',')}|${store.db.characters.map(entry => `${entry.id}:${entry.name}:${entry.folder}:${entry.cover?.length ?? 0}:${hasPresets(entry)}`).join(',')}`
            /** Builds the frame of the current view when it changed; otherwise only repaints what the queue moved. */
            const render = () => {
                const sign = signature()
                if (sign !== built) {
                    const inside = el.contains(document.activeElement) && document.activeElement !== el
                    hideFace()
                    el.dataset.view = prod.view
                    el.innerHTML = prod.view === 'run' ? runHtml() : planHtml()
                    built = sign
                    errorsSign = shotsSign = null
                    hovered = ''
                    // 안쪽 칸에 있던 포커스가 다시 그리며 사라지면 팝업 자체로 돌린다(블록 밖으로 빠지면 갤러리로 넘어가 팝업이 닫힌다).
                    if (inside) el.focus()
                }
                paint()
            }

            // ---- 값 칠하기 ---------------------------------------------------------
            const paint = () => {
                if (!prod.open) return
                if (prod.view === 'run') paintRun(); else paintPlan()
                paintGo()
            }
            const paintGo = () => {
                const go = $('[data-go]', el)
                if (!go) return
                const action = queue.running && !queue.stopping ? ['prod-stop', `${icon('stop')}일시정지`, 'Ctrl+.']
                    : queue.running ? ['prod-start', '멈추는 중 · 이어서', 'Ctrl+Enter']
                    : ['prod-start', `${icon('play')}${store.unfinished().some(job => job.done > 0) ? '이어서 시작' : '시작'}`, 'Ctrl+Enter']
                const html = `<button type="button" tabindex="-1" class="act prod-go-btn" data-do="${action[0]}" data-keep-focus>${action[1]}<kbd>${action[2]}</kbd></button>`
                if (go.innerHTML !== html) go.innerHTML = html
            }
            const planFormula = () => {
                const jobs = store.waiting()
                const stats = store.queueStats()
                const errors = stats.errors ? ` · <em>오류 ${NB.count(stats.errors)}건</em>` : ''
                if (!jobs.length) return `<span class="none">고른 조합이 없어요 · 씬을 고르고 캐릭터 칩을 켜세요</span>${errors}`
                const sceneIds = new Set(jobs.map(job => job.sceneId))
                const kinds = new Set(jobs.map(job => job.characterId))
                const count = jobs[0].count
                const tail = `<span class="prod-meta">예상 ${NB.count(stats.cost)} Anlas · ${NB.span(stats.leftMs)}</span>${errors}`
                // 조합마다 장수가 같고 씬 × 캐릭터가 빈칸 없이 차 있을 때만 곱셈으로 적는다. 아니면 합계로 적는다.
                if (jobs.length === sceneIds.size * kinds.size && jobs.every(job => job.count === count && !job.done)) {
                    const who = kinds.has(null) ? (kinds.size > 1 ? `(씬 그대로 + 캐릭터 <b>${kinds.size - 1}</b>)` : '씬 그대로') : `캐릭터 <b>${kinds.size}</b>`
                    return `씬 <b>${sceneIds.size}</b> × ${who} × <b>${NB.count(count)}</b>장 = <b class="prod-total">${NB.count(stats.left)}장</b>${tail}`
                }
                return `씬 <b>${sceneIds.size}</b> · 조합 <b>${NB.count(jobs.length)}</b>건 · 합계 <b class="prod-total">${NB.count(stats.left)}장</b>${tail}`
            }
            const delayText = run => run.delay === 'fixed' ? `${run.fixed}초씩 대기` : run.delay === 'random' ? `${run.min}~${run.max}초 대기` : '대기 없음'
            const paintPlan = () => {
                const db = store.db
                const formula = $('[data-formula]', el)
                if (!formula) return
                formula.innerHTML = planFormula()
                const run = db.run
                $('[data-rule-sum]', el).innerHTML = `기본 <b>${NB.count(db.count)}장</b> · <b>${ORDER.find(([key]) => key === run.order)?.[1]}</b> · <b>${delayText(run)}</b> · 재시도 <b>${run.retry}회</b> · 연속 <b>${run.streak}회</b>면 멈춤 · 하위 폴더 <b>${SUB.find(([key]) => key === run.sub)?.[1]}</b>`
                $('[data-rules-btn]', el).toggleAttribute('data-current', ui.rules)
                // 씬·캐릭터가 지워졌으면 고른 묶음과 커서를 남은 것으로 맞춘다.
                const live = sceneIds()
                ui.picked = new Set([...ui.picked].filter(id => live.includes(id)))
                if (!live.includes(ui.scene)) ui.scene = live[0] ?? ''
                if (!live.includes(ui.anchor)) ui.anchor = ui.scene
                if (!$(`[data-chip="${CSS.escape(ui.chip)}"]`, el)) ui.chip = SAME
                const ids = targets()
                $('[data-picked-count]', el).textContent = ui.picked.size ? `${ui.picked.size}개 고름` : '고른 씬 없음 · 커서의 씬에 적용'
                const unfinished = store.unfinished()
                for (const row of $$('[data-scene]', el)) {
                    const id = row.dataset.scene
                    row.toggleAttribute('data-picked', ui.picked.has(id))
                    row.toggleAttribute('data-target', ids.includes(id))
                    const jobs = unfinished.filter(job => job.sceneId === id)
                    const swaps = jobs.filter(job => job.characterId).length
                    const left = jobs.reduce((sum, job) => sum + Math.max(0, job.count - job.done), 0)
                    const sum = jobs.length ? `${swaps ? `${NB.count(swaps)}명 · ` : ''}${NB.count(left)}장` : ''
                    const node = $('[data-sum]', row)
                    if (node.textContent !== sum) node.textContent = sum
                }
                let linked = 0
                for (const chip of $$('[data-chip]', el)) {
                    const key = chip.dataset.chip
                    const state = stateOf(key)
                    if (chip.dataset.state !== state) chip.dataset.state = state
                    chip.setAttribute('aria-pressed', state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false')
                    if (key.startsWith('folder:')) {
                        const list = store.db.characters.filter(entry => (entry.folder || store.NO_FOLDER) === key.slice(7))
                        $('[data-count]', chip).textContent = `${list.filter(entry => stateOf(entry.id)).length} / ${list.length}명`
                    } else {
                        chip.toggleAttribute('data-own', Boolean(ids.length && ownValues(characterOfKey(key))))
                        if (key !== SAME && state) linked++
                    }
                }
                $('[data-char-count]', el).textContent = `${linked}명 · 캐릭터마다 따로 생성`
                paintRules()
                paintCursor()
                drawLines()
            }
            const paintRules = () => {
                const panel = $('[data-rules]', el)
                if (!panel) return
                panel.hidden = !ui.rules
                const run = store.db.run
                const values = { ...run, count: store.db.count, fill: 'add' }
                for (const input of $$('[data-rule]', panel)) if (input !== document.activeElement) input.value = values[input.dataset.rule]
                for (const box of $$('[data-choice]', panel)) for (const button of $$('button', box)) button.toggleAttribute('data-current', button.dataset.arg === `${box.dataset.choice}:${values[box.dataset.choice]}`)
                for (const part of $$('[data-delay]', panel)) part.hidden = part.dataset.delay !== run.delay
            }
            const paintCursor = () => {
                el.dataset.side = ui.rules ? 'rules' : prod.view === 'run' ? ui.area : ui.side
                if (prod.view === 'run') return paintRunCursor()
                for (const row of $$('[data-scene]', el)) row.toggleAttribute('data-cursor', row.dataset.scene === ui.scene)
                for (const chip of $$('[data-chip]', el)) chip.toggleAttribute('data-cursor', chip.dataset.chip === ui.chip)
            }
            /** Draws the curves from the bundle of target scenes to the character folders (and `씬 그대로`) that hold any of their pairs. */
            const drawLines = () => {
                const svg = $('[data-lines]', el)
                if (!svg || !prod.open) return
                const cols = svg.parentElement
                const box = cols.getBoundingClientRect()
                const sceneList = $('[data-list="scene"]', el).getBoundingClientRect()
                const charList = $('[data-list="char"]', el).getBoundingClientRect()
                svg.setAttribute('viewBox', `0 0 ${Math.max(1, box.width)} ${Math.max(1, box.height)}`)
                const clampIn = (y, list) => Math.max(list.top - box.top, Math.min(list.bottom - box.top, y))
                const rows = targets().map(id => $(`[data-scene="${id}"]`, el)?.getBoundingClientRect()).filter(Boolean)
                    .filter(rect => rect.bottom > sceneList.top && rect.top < sceneList.bottom)
                if (!rows.length) { svg.innerHTML = ''; return }
                const edge = sceneList.right - box.left + 10
                const ys = rows.map(rect => clampIn(rect.top - box.top + rect.height / 2, sceneList))
                const top = Math.min(...ys)
                const bottom = Math.max(...ys)
                const middle = (top + bottom) / 2
                let paths = `<path class="prod-spine" d="M${edge} ${clampIn(top - 8, sceneList)} L${edge} ${clampIn(bottom + 8, sceneList)}"/>` + rows.map((rect, index) => `<path d="M${rect.right - box.left + 2} ${ys[index]} L${edge} ${ys[index]}"/>`).join('')
                for (const node of $$('[data-chip^="folder:"], [data-chip="same"]', el)) {
                    const state = node.dataset.state
                    if (!state) continue
                    const rect = node.getBoundingClientRect()
                    const x = rect.left - box.left - 4
                    const y = clampIn(rect.top - box.top + rect.height / 2, charList)
                    const bend = (x - edge) / 2
                    paths += `<path ${state === 'some' ? 'class="prod-some"' : ''} d="M${edge} ${middle} C${edge + bend} ${middle} ${x - bend} ${y} ${x} ${y}"/>`
                }
                svg.innerHTML = paths
            }
            let lineFrame = 0
            const linesSoon = () => { if (!lineFrame) lineFrame = requestAnimationFrame(() => { lineFrame = 0; drawLines() }) }
            new ResizeObserver(linesSoon).observe(el)
            el.addEventListener('scroll', linesSoon, true)

            // ---- 진행 보기 칠하기 ---------------------------------------------------
            const resultOf = jobId => store.session.results.find(result => result.jobId === jobId) ?? null
            const runFormula = stats => `<b class="prod-total">${NB.count(stats.done)}</b> / ${NB.count(stats.total)}장<span class="prod-meta">남은 ${NB.span(stats.leftMs)}</span>${stats.errors ? ` · <em>오류 ${NB.count(stats.errors)}</em>` : ''}`
            // 오류 목록과 최근 이미지는 내용이 바뀔 때만 다시 그린다(null은 아직 그리지 않음).
            let errorsSign = null
            let shotsSign = null
            const paintRun = () => {
                const stats = store.queueStats()
                const formula = $('[data-formula]', el)
                if (!formula) return
                formula.innerHTML = queue.items.length ? runFormula(stats) : '<span class="none">진행할 작업이 없어요</span>'
                const bar = $('[data-bar]', el)
                if (bar) bar.style.width = `${(stats.total ? stats.done / stats.total * 100 : 0).toFixed(1)}%`
                // 바뀐 칸만 고친다(작업 260건이어도 한 장마다 한두 칸).
                for (const job of queue.items) {
                    const key = `${job.state}|${job.done}|${job.count}`
                    if (grid.seen.get(job.id) === key) continue
                    let cell = grid.cells.get(job.id)
                    if (!cell) { cell = $(`[data-job="${job.id}"]`, el); if (!cell) continue; grid.cells.set(job.id, cell) }
                    grid.seen.set(job.id, key)
                    cell.dataset.st = job.state
                    cell.style.setProperty('--p', job.count ? Math.min(1, job.done / job.count).toFixed(3) : '0')
                }
                const failed = queue.items.filter(job => job.state === 'error')
                const errorSign = failed.map(job => `${job.id}:${job.error}:${job.done}:${job.count}:${pairName(job.sceneId, job.characterId)}`).join(',')
                if (errorSign !== errorsSign) {
                    errorsSign = errorSign
                    const count = $('[data-error-count]', el)
                    count.textContent = failed.length ? `${NB.count(failed.length)}건 · 고쳐서 다시` : '없음'
                    count.classList.toggle('prod-bad', failed.length > 0)
                    $('[data-errors]', el).innerHTML = failed.length ? failed.map(job => `<div class="prod-err" data-do="prod-err" data-arg="${job.id}" data-error="${job.id}">
                        <span class="prod-err-text"><b>${esc(pairName(job.sceneId, job.characterId))}</b><span class="prod-err-why">${esc(job.error || '오류')} · ${NB.count(job.done)}/${NB.count(job.count)}장</span></span>
                        <button type="button" tabindex="-1" class="icon-btn" data-do="prod-err-edit" data-arg="${job.id}" data-keep-focus>${icon('pencil', '이 씬 고치기 (Enter)')}</button>
                        <button type="button" tabindex="-1" class="icon-btn" data-do="prod-err-retry" data-arg="${job.id}" data-keep-focus>${icon('retry', '다시 시도 (R)')}</button></div>`).join('')
                        : '<p class="none">오류가 없어요</p>'
                }
                const shots = store.recentShots(SHOTS)
                const shotSign = shots.map(result => result.id).join(',')
                if (shotSign !== shotsSign) {
                    shotsSign = shotSign
                    $('[data-shots]', el).innerHTML = shots.length ? shots.map((result, index) => `<button type="button" tabindex="-1" data-do="prod-shot" data-arg="${result.id}" data-shot="${index}" data-keep-focus title="${esc(result.label)} · 기록에서 보기"><img src="${result.image}" alt=""></button>`).join('')
                        : '<p class="none">이번 실행에서 만든 이미지가 여기에 보여요</p>'
                }
                paintRunCursor()
            }
            const cellJob = key => { const [sceneId, characterId] = key.split('|'); return store.jobOf(sceneId, characterId || null) }
            const cellInfo = key => {
                if (!key) return ''
                const [sceneId, characterId] = key.split('|')
                const job = cellJob(key)
                const state = !job ? '작업 없음' : job.state === 'run' ? `${NB.count(job.done + 1)}장째 만드는 중` : job.state === 'error' ? `오류 · ${job.error}` : job.state === 'done' ? '완료' : job.done ? '이어서 만들 차례' : '대기'
                return `<b>${esc(pairName(sceneId, characterId || null))}</b> · ${job ? `${NB.count(job.done)} / ${NB.count(job.count)}장 · ` : ''}${esc(state)}`
            }
            let hovered = ''
            const paintRunCursor = () => {
                const keys = [...$$('[data-cell]', el)].map(cell => cell.dataset.cell)
                if (!keys.includes(ui.cell)) ui.cell = keys[0] ?? ''
                const failed = queue.items.filter(job => job.state === 'error').map(job => job.id)
                if (!failed.includes(ui.error)) ui.error = failed[0] ?? ''
                ui.shot = NB.clamp(ui.shot, 0, Math.max(0, $$('[data-shot]', el).length - 1))
                // 오류나 이미지가 사라져 고른 영역이 비면 칸으로 돌아간다.
                if (!areas().includes(ui.area)) ui.area = 'cells'
                if (!ui.rules) el.dataset.side = ui.area
                for (const cell of $$('[data-cell][data-cursor]', el)) if (cell.dataset.cell !== ui.cell) cell.removeAttribute('data-cursor')
                $(`[data-cell="${ui.cell}"]`, el)?.setAttribute('data-cursor', '')
                for (const row of $$('[data-error]', el)) row.toggleAttribute('data-cursor', row.dataset.error === ui.error)
                for (const shot of $$('[data-shot]', el)) shot.toggleAttribute('data-cursor', +shot.dataset.shot === ui.shot)
                const status = $('[data-status]', el)
                if (status) status.innerHTML = cellInfo(hovered || (ui.area === 'cells' ? ui.cell : '')) || '<span class="none">칸에 올리거나 방향키로 고르면 어느 조합이고 몇 장째인지 보여요</span>'
            }
            el.addEventListener('mouseover', event => {
                const cell = event.target.closest?.('[data-cell]')
                const key = cell && el.contains(cell) ? cell.dataset.cell : ''
                if (key !== hovered && prod.view === 'run') { hovered = key; paintRunCursor() }
            })
            el.addEventListener('mouseleave', () => { if (hovered) { hovered = ''; if (prod.view === 'run') paintRunCursor() } })

            // ---- 대표 이미지 썸네일 --------------------------------------------------
            let faceTimer = 0
            // 마우스가 머문 뒤 띄우려던 카드도 함께 거둔다(닫히거나 보기가 바뀐 뒤 떨어진 칩에 카드가 뜨지 않게).
            function hideFace() { clearTimeout(faceTimer); NB.hideCard() }
            const showFace = chip => {
                clearTimeout(faceTimer)
                const character = chip?.isConnected && store.characterOf(chip.dataset.chip)
                if (!character?.cover) { NB.hideCard(); return }
                NB.floatCard(chip, `<img src="${character.cover}" alt=""><b>${esc(character.name)}</b><span>${esc(character.folder || store.NO_FOLDER)}${hasPresets(character) ? ` · 프리셋 ${store.presetsOf(character).filter(Boolean).length}` : ''}</span>`, 'prod-face-card')
            }
            el.addEventListener('mouseover', event => {
                const chip = event.target.closest?.('.prod-chip[data-chip]')
                if (!chip || chip.contains(event.relatedTarget)) return
                clearTimeout(faceTimer)
                faceTimer = setTimeout(() => showFace(chip), FACE_DELAY)
            })
            el.addEventListener('mouseout', event => {
                const chip = event.target.closest?.('.prod-chip[data-chip]')
                if (!chip || chip.contains(event.relatedTarget)) return
                hideFace()
            })

            // ---- 조작: 세팅 ----------------------------------------------------------
            const sceneIds = () => scenes().map(entry => entry.id)
            const pick = (id, on = !ui.picked.has(id)) => { if (!sceneIds().includes(id)) return; if (on) ui.picked.add(id); else ui.picked.delete(id) }
            const changed = () => { paintPlan(); store.touch('legend') }
            const setSide = side => {
                ui.side = side
                if (ui.rules) closeRules()
                changed()
                $(`[data-${side === 'scene' ? 'scene' : 'chip'}][data-cursor]`, el)?.scrollIntoView({ block: 'nearest' })
                if (side === 'char') showFace($(`[data-chip="${CSS.escape(ui.chip)}"]`, el)); else hideFace()
            }
            const moveScene = (direction, sweep) => {
                const ids = sceneIds()
                const index = ids.indexOf(ui.scene)
                const next = ids[NB.clamp(index + direction, 0, ids.length - 1)]
                if (!next || next === ui.scene) return
                // 파일 탐색기처럼 Shift+방향키로 지나간 씬을 고른 묶음에 더한다(갤러리의 Shift+방향키와 같은 뜻).
                if (sweep) { pick(ui.scene, true); pick(next, true) } else ui.anchor = next
                ui.scene = next
                changed()
                $(`[data-scene="${next}"]`, el)?.scrollIntoView({ block: 'nearest' })
            }
            /** Up and down look for the nearest item in the next visual row of the chip grid, so they cross folder rows; left and right stay in the row. */
            const neighbour = key => {
                const items = $$('[data-chip]', el)
                const current = items.find(item => item.dataset.chip === ui.chip) ?? items[0]
                if (!current) return null
                const box = current.getBoundingClientRect()
                const boxes = items.map(item => ({ item, box: item.getBoundingClientRect() }))
                if (key === 'ArrowLeft' || key === 'ArrowRight') {
                    const right = key === 'ArrowRight'
                    return boxes.filter(entry => Math.abs(entry.box.top - box.top) < 4 && (right ? entry.box.left > box.left + 4 : entry.box.left < box.left - 4))
                        .sort((a, b) => right ? a.box.left - b.box.left : b.box.left - a.box.left)[0]?.item ?? null
                }
                const down = key === 'ArrowDown'
                const beyond = boxes.filter(entry => down ? entry.box.top > box.top + 4 : entry.box.top < box.top - 4)
                if (!beyond.length) return null
                const edge = down ? Math.min(...beyond.map(entry => entry.box.top)) : Math.max(...beyond.map(entry => entry.box.top))
                return beyond.filter(entry => Math.abs(entry.box.top - edge) < 4).sort((a, b) => Math.abs(a.box.left - box.left) - Math.abs(b.box.left - box.left))[0].item
            }
            const moveChip = key => {
                const next = neighbour(key)
                if (!next) { if (key === 'ArrowLeft') setSide('scene'); return }
                ui.chip = next.dataset.chip
                paintCursor()
                next.scrollIntoView({ block: 'nearest' })
                showFace(next)
            }
            const toggleChip = key => {
                const ids = targets()
                if (!ids.length) { NB.toast('먼저 왼쪽에서 씬을 골라 주세요'); return }
                if (key.startsWith('folder:')) store.toggleFolderPairs(ids, key.slice(7))
                else store.togglePairs(ids, characterOfKey(key))
            }
            const pickAll = () => {
                const ids = sceneIds()
                const all = ids.every(id => ui.picked.has(id))
                ui.picked = new Set(all ? [] : ids)
                changed()
            }
            const editScene = id => { store.editScene(id, 'production'); store.flush(); NB.go('editor') }
            const editChip = key => {
                if (key.startsWith('folder:')) return false
                if (key === SAME) return editScene(ui.scene)
                hideFace()
                store.editCharacter(key, 'production')
                store.flush()
                // 캐릭터 편집 자리(character-sheet)는 다른 블록이 맡는다. 아직 없으면 시트만 열리고 포커스는 팝업에 남는다.
                NB.go('character-sheet')
            }

            // 이 조합에만 쓰는 값(F2): 고른 씬 × 칩 하나의 작업에만 장수·추가 프롬프트·저장 폴더를 적는다. 씬과 캐릭터의 원본은 그대로다.
            const pairWindow = key => {
                if (key.startsWith('folder:')) { NB.toast('폴더 줄에는 따로 적을 수 없어요 · 캐릭터 칩에서 F2'); return }
                const ids = targets()
                if (!ids.length) { NB.toast('먼저 왼쪽에서 씬을 골라 주세요'); return }
                const characterId = characterOfKey(key)
                const name = characterId ? store.characterOf(characterId)?.name ?? '' : '씬 그대로'
                const title = ids.length > 1 ? `고른 씬 ${ids.length}개 × ${name}` : `${store.sceneOf(ids[0])?.name ?? ''} × ${name}`
                const job = ids.map(id => store.jobOf(id, characterId)).find(item => item && item.state !== 'done') ?? null
                const anchor = $(`[data-chip="${CSS.escape(key)}"]`, el)
                anchor?.scrollIntoView({ block: 'nearest' })
                hideFace()
                const overlay = NB.openOverlay(`<div class="prod-mini" role="dialog" aria-label="이 조합에만 쓰는 값">
                    <p class="prod-mini-title"><b>${esc(title)}</b><span class="none">이 조합에만</span></p>
                    <label class="prod-mini-field"><span>장수</span><input data-pair="count" inputmode="numeric" spellcheck="false"></label>
                    <label class="prod-mini-field"><span>추가 프롬프트</span><input data-pair="extra" spellcheck="false" placeholder="이 조합에만 덧붙일 태그"></label>
                    <label class="prod-mini-field"><span>저장 폴더</span><input data-pair="folder" spellcheck="false" placeholder="씬 폴더 그대로"></label>
                    <p class="prod-mini-note none">씬과 캐릭터의 원본은 바뀌지 않아요${job ? '' : ' · 저장하면 이 조합이 연결돼요'}</p>
                    <p class="prod-mini-foot"><span class="none">다음 칸<kbd>Enter</kbd></span>
                        <button type="button" class="act" data-pair-cancel>취소<kbd>Esc</kbd></button><button type="button" class="act prod-save" data-pair-save>저장<kbd>Ctrl+Enter</kbd></button></p></div>`,
                event => {
                    if (event.key === 'Tab') {
                        event.preventDefault()
                        const index = inputs.indexOf(document.activeElement)
                        inputs[(index + (event.shiftKey ? -1 : 1) + inputs.length) % inputs.length].focus()
                        return true
                    }
                    if (event.key !== 'Enter') return
                    event.preventDefault()
                    if (document.activeElement?.matches('[data-pair-cancel]')) { NB.closeOverlay(); return true }
                    const index = inputs.indexOf(document.activeElement)
                    if (!(event.ctrlKey || event.metaKey) && index >= 0 && index < inputs.length - 1) inputs[index + 1].focus(); else save()
                    return true
                }, null, 'overlay clear')
                const inputs = $$('[data-pair]', overlay)
                const values = { count: job?.count ?? store.db.count, extra: job?.extra ?? '', folder: job?.folder ?? '' }
                for (const input of inputs) input.value = values[input.dataset.pair]
                const panel = $('.prod-mini', overlay)
                const at = (anchor ?? el).getBoundingClientRect()
                panel.style.left = `${NB.clamp(at.left, 8, innerWidth - panel.offsetWidth - 8)}px`
                const below = at.bottom + 6 + panel.offsetHeight <= innerHeight - 8
                panel.style.top = `${NB.clamp(below ? at.bottom + 6 : at.top - panel.offsetHeight - 6, 8, Math.max(8, innerHeight - panel.offsetHeight - 8))}px`
                const save = () => {
                    const raw = Math.round(Number(inputs[0].value))
                    const patch = { extra: inputs[1].value.trim(), folder: inputs[2].value.trim() || null }
                    if (raw > 0) patch.count = raw
                    if (store.pairState(ids, characterId) !== 'all') store.togglePairs(ids, characterId)
                    const written = store.setPairs(ids, characterId, patch)
                    NB.closeOverlay()
                    if (written) NB.toast(`${title} · 이 조합에만 적었어요`)
                }
                overlay.addEventListener('click', event => {
                    if (event.target.closest('[data-pair-save]')) save()
                    else if (event.target.closest('[data-pair-cancel]')) NB.closeOverlay()
                })
                inputs[0].focus()
                inputs[0].select()
            }

            // 실행 규칙(F4): 식 아래 한 줄을 칸 위에 겹쳐 펼친다(아래 칸을 밀어내지 않는다). ↑ ↓ 칸 이동, ← → 선택지, 숫자 칸은 바로 입력.
            const controls = () => $$('[data-rule-control]', el).filter(control => control.offsetParent !== null)
            const toggleRules = (on = !ui.rules) => {
                // 닫기 전에 적던 숫자를 먼저 저장한다(키나 클릭으로 닫으면 change가 오지 않을 수 있다).
                if (!on) commit(document.activeElement)
                ui.rules = on
                paintRules()
                if (on) { hideFace(); controls()[0]?.focus(); controls()[0]?.select?.() } else el.focus()
                changed()
            }
            function closeRules() { toggleRules(false) }
            /** Tab and Enter go round the controls; ↑ ↓ stop at the ends. */
            const stepControl = (direction, round = false) => {
                const list = controls()
                const index = list.indexOf(document.activeElement)
                const to = index + direction
                const next = list[round ? (to + list.length) % list.length : NB.clamp(to, 0, list.length - 1)] ?? list[0]
                commit(document.activeElement)
                next?.focus()
                next?.select?.()
            }
            const commit = input => {
                if (!input?.dataset?.rule) return
                const name = input.dataset.rule
                if (name === 'count') { const value = Math.round(Number(input.value)); if (value > 0 && value !== Number(store.db.count)) store.write('count', Math.min(9999, value)) }
                else if (input.value.trim() !== '' && Number.isFinite(Number(input.value)) && String(store.db.run[name]) !== input.value) store.setRun(name, input.value)
                // 받지 않은 값(0, 글자)은 칸에 남기지 않고 지금 값으로 되돌린다.
                const run = store.db.run
                input.value = name === 'count' ? store.db.count : run[name]
            }
            const choose = (name, key) => {
                if (name === 'fill') { if (key === 'fill') NB.toast('빼고 채우기는 아직 준비 중이에요 · 지금은 그대로 더해요'); return }
                store.setRun(name, key)
            }
            const shiftChoice = (box, direction) => {
                const options = $$('button', box).map(button => button.dataset.arg.split(':')[1])
                const now = options.indexOf($('button[data-current]', box)?.dataset.arg.split(':')[1])
                choose(box.dataset.choice, options[NB.clamp(now + direction, 0, options.length - 1)])
            }
            el.addEventListener('change', event => commit(event.target))

            // ---- 조작: 진행 ----------------------------------------------------------
            const openResult = result => {
                if (!result) { NB.toast('이 조합은 아직 만든 이미지가 없어요'); return }
                // 기록 블록이 대기열 결과 범위로 그 이미지에서 열린다. 기록으로 가면 이 팝업은 닫힌다(가려지므로).
                store.selectScene(result.state.sceneId)
                store.setHistory({ scope: 'run', view: 'one' })
                store.showResult(Math.max(0, store.sceneResults().indexOf(result)))
                store.flush()
                NB.go('history')
            }
            const retry = ids => { if (store.retryJobs(ids) && !queue.running) store.startQueue() }
            const areas = () => ['cells', ...queue.items.some(job => job.state === 'error') ? ['errors'] : [], ...store.recentShots(1).length ? ['shots'] : []]
            const moveRun = key => {
                hovered = ''
                if (ui.area === 'errors') {
                    const ids = queue.items.filter(job => job.state === 'error').map(job => job.id)
                    if (key === 'ArrowUp' || key === 'ArrowDown') ui.error = ids[NB.clamp(ids.indexOf(ui.error) + (key === 'ArrowDown' ? 1 : -1), 0, ids.length - 1)] ?? ''
                    else if (key === 'ArrowLeft') ui.area = 'cells'
                } else if (ui.area === 'shots') {
                    if (key === 'ArrowLeft' || key === 'ArrowRight') ui.shot += key === 'ArrowRight' ? 1 : -1
                    else if (key === 'ArrowUp') ui.area = 'cells'
                } else {
                    const [sceneId, characterId] = ui.cell.split('|')
                    const row = grid.rows.indexOf(sceneId)
                    const column = grid.columns.indexOf(characterId || null)
                    const nextRow = row + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)
                    const nextColumn = column + (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0)
                    if (nextRow >= grid.rows.length && areas().includes('shots')) ui.area = 'shots'
                    else if (nextColumn >= grid.columns.length && areas().includes('errors')) ui.area = 'errors'
                    else if (grid.rows.length) ui.cell = `${grid.rows[NB.clamp(nextRow, 0, grid.rows.length - 1)]}|${grid.columns[NB.clamp(nextColumn, 0, grid.columns.length - 1)] ?? ''}`
                }
                paintRunCursor()
                el.dataset.side = ui.area
                store.touch('legend')
                $(`[data-area="${ui.area}"] [data-cursor], [data-area="${ui.area}"][data-cursor]`, el)?.scrollIntoView({ block: 'nearest' })
            }
            const enterRun = () => {
                if (ui.area === 'errors') { const job = queue.items.find(item => item.id === ui.error); if (job) editScene(job.sceneId); return }
                if (ui.area === 'shots') { openResult(store.recentShots(SHOTS)[ui.shot]); return }
                const job = cellJob(ui.cell)
                openResult(job ? resultOf(job.id) : null)
            }

            // ---- 입력 연결 ------------------------------------------------------------
            const plan = () => prod.view === 'plan'
            const typing = () => Boolean(document.activeElement?.matches?.('input, textarea'))
            const setting = side => () => plan() && !ui.rules && (!side || ui.side === side)
            const move = (event, key) => {
                if (prod.view === 'run') return moveRun(key)
                if (ui.rules) {
                    if (key === 'ArrowUp' || key === 'ArrowDown') return stepControl(key === 'ArrowDown' ? 1 : -1)
                    const box = document.activeElement?.closest?.('[data-choice]')
                    if (!box || typing()) return false
                    return shiftChoice(box, key === 'ArrowRight' ? 1 : -1)
                }
                if (ui.side === 'scene') {
                    if (key === 'ArrowRight') return setSide('char')
                    if (key === 'ArrowLeft') return
                    return moveScene(key === 'ArrowDown' ? 1 : -1, false)
                }
                moveChip(key)
            }
            const escape = () => { if (ui.rules) toggleRules(false); else close() }
            NB.on('production-close', close)
            NB.on('prod-view', view => { store.setProductionView(view) })
            NB.on('prod-start', () => store.startQueue())
            NB.on('prod-stop', () => store.stopQueue())
            NB.on('prod-scene', (id, row, event) => {
                // 클릭은 그 씬만, Ctrl+클릭은 하나씩 더하거나 빼고, Shift+클릭은 마지막으로 누른 씬부터 이어서 더한다.
                if (event?.ctrlKey || event?.metaKey) { pick(id); ui.anchor = id }
                else if (event?.shiftKey) { const ids = sceneIds(); const [from, to] = [ids.indexOf(ui.anchor), ids.indexOf(id)].sort((a, b) => a - b); ids.slice(Math.max(0, from), to + 1).forEach(each => pick(each, true)) }
                else { ui.picked = new Set([id]); ui.anchor = id }
                ui.scene = id
                if (ui.rules) toggleRules(false)
                setSide('scene')
            })
            NB.on('prod-pick', id => { if (ui.rules) closeRules(); pick(id); ui.scene = id; ui.anchor = id; setSide('scene') })
            NB.on('prod-edit-scene', id => { if (ui.rules) closeRules(); ui.scene = id; ui.side = 'scene'; paintCursor(); editScene(id) })
            NB.on('prod-chip', key => { ui.chip = key; if (ui.rules) toggleRules(false); ui.side = 'char'; toggleChip(key); changed() })
            NB.on('prod-edit-chip', key => { if (ui.rules) closeRules(); ui.chip = key; ui.side = 'char'; paintCursor(); editChip(key) })
            NB.on('prod-pair', key => { if (ui.rules) closeRules(); ui.chip = key; ui.side = 'char'; paintCursor(); pairWindow(key) })
            NB.on('prod-rules', () => toggleRules())
            NB.on('prod-rule', arg => { const [name, key] = arg.split(':'); choose(name, key); $(`[data-choice="${name}"]`, el)?.focus() })
            NB.on('prod-cell', key => { ui.cell = key; ui.area = 'cells'; paintRunCursor(); enterRun() })
            NB.on('prod-err', id => { ui.error = id; ui.area = 'errors'; paintRunCursor() })
            NB.on('prod-err-edit', id => { const job = queue.items.find(item => item.id === id); if (job) editScene(job.sceneId) })
            NB.on('prod-err-retry', id => retry([id]))
            NB.on('prod-retry-all', () => retry())
            NB.on('prod-shot', id => openResult(store.session.results.find(result => result.id === id)))
            NB.bind('production', [
                { on: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], caps: ['방향키'], label: '이동', run: move },
                { on: ['Shift+ArrowUp', 'Shift+ArrowDown'], caps: ['Shift+↑↓'], label: '범위 고르기', when: setting('scene'), run: (event, key) => moveScene(key === 'Shift+ArrowDown' ? 1 : -1, true) },
                { on: ['Tab', 'Shift+Tab'], caps: ['Tab'], label: '씬 ↔ 캐릭터', when: setting(), run: () => setSide(ui.side === 'scene' ? 'char' : 'scene') },
                { on: ['Tab', 'Shift+Tab'], when: () => plan() && ui.rules, run: (event, key) => stepControl(key === 'Tab' ? 1 : -1, true) },
                { on: ['Tab', 'Shift+Tab'], caps: ['Tab'], label: '칸 · 오류 · 이미지', when: () => !plan(), run: (event, key) => {
                    const list = areas()
                    ui.area = list[(list.indexOf(ui.area) + (key === 'Tab' ? 1 : -1) + list.length) % list.length]
                    moveRun('')
                } },
                { on: 'Space', label: '고르기', when: setting('scene'), run: () => { pick(ui.scene); ui.anchor = ui.scene; changed() } },
                { on: 'Space', label: '켜기·끄기', when: setting('char'), run: () => toggleChip(ui.chip) },
                { on: 'Ctrl+A', label: '씬 전부', when: setting('scene'), run: pickAll },
                { on: 'Ctrl+A', when: setting('char'), run: pickAll },
                { on: 'Enter', label: '고치기', when: setting(), run: () => ui.side === 'scene' ? editScene(ui.scene) : editChip(ui.chip) },
                { on: 'Enter', when: () => plan() && ui.rules, run: () => stepControl(1, true) },
                { on: 'F2', label: '이 조합만', when: setting('char'), run: () => pairWindow(ui.chip) },
                { on: 'F4', label: '실행 규칙', when: plan, run: () => toggleRules() },
                { on: 'Enter', label: '열기', when: () => !plan(), run: enterRun },
                { on: 'R', label: '다시 시도', when: () => !plan(), run: () => {
                    const id = ui.area === 'errors' ? ui.error : cellJob(ui.cell)?.state === 'error' ? cellJob(ui.cell).id : ''
                    if (id) retry([id]); else NB.toast('오류인 칸이나 오류 줄에서 눌러 주세요')
                } },
                { on: 'Shift+R', label: '전부 다시 시도', when: () => !plan(), run: () => retry() },
                { on: 'V', when: () => !typing(), run: () => store.setProductionView(plan() ? 'run' : 'plan') },
                { on: 'Escape', caps: ['Esc'], label: '닫기', run: escape },
            ])

            // ---- 구독 ----------------------------------------------------------------
            const shell = topics => {
                // 갤러리·폴더·기록은 이 창에 가려지므로 그리로 옮기거나 다른 화면으로 가면 닫는다(기록 블록과 같은 규칙).
                if (prod.open && (store.session.page !== 'images' || (topics.has('zone') && ['gallery', 'folders', 'history'].includes(NB.currentZone())))) {
                    store.closeProduction()
                    return
                }
                const { open } = prod
                el.toggleAttribute('data-open', open)
                document.body.toggleAttribute('data-production-open', open)
                if (!open) { hideFace(); built = ''; return }
                if (topics.has('zone') && NB.currentZone() !== 'production') hideFace()
                if (topics.has('production')) {
                    if (prod.view === 'run') { ui.rules = false; ui.area = 'cells' }
                    render()
                    store.touch('legend')
                }
            }
            store.watch(['production', 'page', 'zone'], shell)
            store.watch(['queue', 'data'], () => { if (prod.open) render() })
        },
    }
})(window.NB)
