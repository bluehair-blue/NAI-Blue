// 스마트 툴 화면: 왼쪽 도구 | 가운데 작업대 | 오른쪽 옵션 | 아래 거쳐 온 길. 이미지 한 장을 열어 도구로 손보고, 결과에 다른 도구를 이어 쓴다.
// 순서: 이미지 열기 → 도구 고르기 → 옵션 → 실행 → 전후 비교 → 저장 또는 다음 도구.
// 도구는 흉내 어댑터의 tool()이 처리한다(초안은 색·흐림·모자이크만 입힌다). 고른 도구와 옵션, 외부 전송 동의는 저장되고(db.tools) 이미지와 결과는 이번 세션에만 남는다.
// 붓으로 칠하는 도구(Inpainting, 모자이크)의 칠하기는 포인터 작업이다. 칠하지 않고 실행하면 초안은 가운데에 적용한다.
;(NB => {
    const { $, $$, esc, icon } = NB
    const F = NB.fields
    const PAGE = 'tools'
    const EMOTIONS = ['neutral', 'happy', 'sad', 'angry', 'scared', 'surprised', 'tired', 'excited', 'nervous', 'thinking', 'confused', 'shy', 'disgusted', 'smug', 'bored', 'laughing', 'irritated', 'embarrassed', 'worried', 'determined', 'blushing']
    const strength = (value = 0.7) => ['number', 'strength', '강도', { min: 0, max: 1, inc: 0.05 }, value]
    const keep = ['number', 'keep', '원본 유지도', { min: 0, max: 5, inc: 1 }, 2]
    const brush = ['number', 'brush', '붓 크기', { min: 8, max: 200, inc: 8, unit: 'px' }, 48]
    // fields: [칸 종류, 키, 이름, 설정, 기본값]. cost는 줄 끝에 보이는 표시(Anlas를 쓰는 도구, 외부 서버로 보내는 도구).
    const TOOLS = [
        { id: 'inpaint', group: '고치기', name: 'Inpainting', cost: 'Anlas', paint: true, note: '작업대의 결과 그림에서 고칠 자리를 칠한 뒤 실행해요.', fields: [['area', 'prompt', '채울 내용', { rows: 2, placeholder: '칠한 자리에 그릴 내용' }, ''], strength(), brush] },
        { id: 'i2i', group: '고치기', name: 'Image to Image', cost: 'Anlas', note: '이 그림을 바탕으로 다시 그려요.', fields: [['area', 'prompt', '프롬프트', { rows: 2, placeholder: '바꿔 그릴 내용' }, ''], strength(0.5), ['number', 'noise', 'Noise', { min: 0, max: 1, inc: 0.05 }, 0.1]] },
        { id: 'mosaic', group: '고치기', name: '모자이크', paint: true, note: '작업대의 결과 그림에서 가릴 자리를 칠한 뒤 실행해요.', fields: [brush, ['number', 'pixel', '픽셀 크기', { min: 4, max: 64, inc: 4, unit: 'px' }, 16]] },
        { id: 'upscale', group: '키우기', name: '업스케일', cost: 'Anlas', note: 'PNG 3MP 이하만 키울 수 있어요. 비용은 NovelAI가 계산해요.', fields: [] },
        { id: 'enhance', group: '키우기', name: 'Enhance MAX', cost: 'Anlas', note: 'V4 · V4.5 전용이에요. 3MP를 목표로 키우면서 다시 다듬어요.', fields: [strength(0.4), ['number', 'noise', 'Noise', { min: 0, max: 1, inc: 0.05 }, 0]] },
        { id: 'lineart', group: '바꾸기', name: '라인아트 추출', note: '선만 남겨요.', fields: [] },
        { id: 'sketch', group: '바꾸기', name: '스케치 변환', note: '거친 스케치로 바꿔요.', fields: [] },
        { id: 'colorize', group: '바꾸기', name: '색칠하기', note: '선화나 흑백 그림에 색을 입혀요.', fields: [['area', 'prompt', '색상 힌트', { rows: 2, placeholder: '예: blue hair, red dress' }, ''], keep] },
        { id: 'emotion', group: '바꾸기', name: '표정 변경', note: '표정만 바꿔요.', fields: [['emotion', 'emotion', '표정', {}, 'happy'], ['area', 'prompt', '추가 프롬프트', { rows: 2, placeholder: '예: closed eyes' }, ''], keep] },
        { id: 'declutter', group: '바꾸기', name: '이미지 정리', note: '글자와 말풍선 같은 잡다한 것을 지워요.', fields: [] },
        { id: 'background', group: '떼어내기 · 읽기', name: '배경 제거', cost: '외부', remote: true, note: '인물만 남기고 배경을 투명하게 해요.', fields: [] },
        { id: 'style', group: '떼어내기 · 읽기', name: '스타일 분석', cost: '외부', remote: true, note: '그림에서 작가·스타일 태그를 읽어요. 그림은 바뀌지 않아요.', fields: [] },
    ]
    const toolOf = id => TOOLS.find(tool => tool.id === id) ?? TOOLS[0]
    /** Picks a tool; what the last tool left on the stage (tags it read, strokes painted for it) goes away. */
    const choose = id => { db().tool = id; Object.assign(state, { tags: null, mask: null, painted: false }); save() }
    const VIEWS = [['side', '나란히'], ['after', '결과'], ['source', '원본']]
    // trail은 거쳐 온 단계({ id, label, name, src, width, height, from }), at은 지금 보는 단계, busy는 실행 중인 요청, mask는 칠한 자리(캔버스).
    const state = { trail: [], at: -1, view: 'side', busy: null, tags: null, help: false, mask: null, painted: false, recent: 0 }
    const now = () => state.trail[state.at] ?? null
    const db = () => NB.store.db.tools ??= { tool: 'emotion', consent: false, options: {} }
    const tool = () => toolOf(db().tool)
    const optionsOf = id => db().options[id] ??= Object.fromEntries(toolOf(id).fields.map(([, key, , , value]) => [key, value]))
    const touch = (...more) => NB.store.touch('tools', ...more)
    const save = () => NB.store.changed('tools')

    /** Starts over from one picture: it becomes the first step of the trail. */
    const open = picture => {
        // 실행 중이던 요청은 버린다(끝난 뒤 새 그림의 단계에 끼어들지 않게).
        state.busy?.cancel()
        Object.assign(state, { busy: null, trail: [{ id: NB.uid('step'), label: '원본', name: picture.name, src: picture.src, width: picture.width, height: picture.height, from: 0 }], at: 0, tags: null, mask: null, painted: false, help: false })
        touch('legend')
    }
    const openFile = async () => { const picture = await NB.backend.pickImage(); if (!picture) return; open(picture); NB.go('tool-stage') }
    const recent = () => NB.store.session.results.slice(0, 8)
    const openResult = result => {
        const [width, height] = String(result.state.size).match(/\d+/g).map(Number)
        open({ name: `${result.label || '생성 이미지'} · seed ${result.seed}`, src: result.image, width, height })
    }
    const goTo = index => { if (!state.trail.length) return; Object.assign(state, { at: NB.clamp(index, 0, state.trail.length - 1), tags: null, mask: null, painted: false }); touch() }
    /** Why the tool cannot run right now, or '' when it can. */
    const blocked = () => !now() ? '이미지를 먼저 열어 주세요' : state.busy ? '실행 중이에요' : tool().remote && !db().consent ? '외부 전송에 동의해야 실행할 수 있어요' : ''
    const run = () => {
        const why = blocked()
        if (why) { NB.toast(why); return }
        const picked = tool()
        const from = state.at
        const request = state.busy = NB.backend.tool(picked.id, now(), { ...optionsOf(picked.id), mask: state.painted ? state.mask : null })
        touch()
        request.done.then(result => {
            if (state.busy !== request) return
            if (result.tags) { state.tags = result.tags; return }
            state.trail.push({ id: NB.uid('step'), label: picked.name, name: state.trail[0].name, from, ...result })
            Object.assign(state, { at: state.trail.length - 1, tags: null, mask: null, painted: false })
        }, error => { if (error.message !== 'cancelled') NB.toast(`${picked.name} 실패 · ${error.message}`) })
            .finally(() => { if (state.busy === request) state.busy = null; touch() })
    }
    const saveResult = () => { if (!now()) { NB.toast('저장할 이미지가 없어요'); return } NB.toast(`도구 폴더에 저장 · NAI_Blue_Edit_${state.at + 1}.png (초안은 파일을 만들지 않아요)`) }
    const toggleHelp = () => { if (!now()) { NB.toast('이미지가 없을 때는 안내가 항상 표시돼요'); return } state.help = !state.help; touch('legend') }

    NB.blocks['tool-list'] = {
        mount(el) {
            NB.menuBlock(el, {
                name: 'tool-list', page: PAGE, title: '도구', home: 'tool-stage', next: 'tool-options', homeLabel: '옵션으로', backLabel: '작업대로', topics: ['tools', 'data'],
                rows: () => TOOLS.map(entry => ({ id: entry.id, label: entry.name, group: entry.group, meta: entry.cost ?? '' })),
                current: () => db().tool,
                choose,
                keys: [{ on: ['Tab', 'Shift+Tab'], caps: ['Tab', 'Shift+Tab'], label: '다음·이전 묶음', run: (event, key) => {
                    const groups = [...new Set(TOOLS.map(entry => entry.group))]
                    const next = groups[(groups.indexOf(tool().group) + (key === 'Tab' ? 1 : -1) + groups.length) % groups.length]
                    choose(TOOLS.find(entry => entry.group === next).id)
                } }],
            })
            NB.digitFree.push('tool-list')
        },
    }

    NB.blocks['tool-stage'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-main')
            NB.zone({ name: 'tool-stage', title: '작업대', letter: 'G', page: PAGE, home: true, el: () => el, focus() { body.focus(); touch() } })
            NB.digitFree.push('tool-stage')
            const GUIDE = [
                ['이미지 열기', `<em>열기</em>${NB.kbd('Ctrl+O')}로 파일을 고르거나 이 자리에 끌어다 놓아요. 위의 최근 생성 이미지는 ${NB.kbd('←', '→')}로 고르고 ${NB.kbd('Enter')}로 열어요.`],
                ['도구 고르기', `왼쪽 <em>도구</em>${NB.kbd('Alt+A')}에서 ${NB.kbd('↑', '↓')}로 고르고 ${NB.kbd('Enter')}로 옵션에 들어가요. <em>Anlas</em>는 비용이 드는 도구, <em>외부</em>는 그림을 외부 서버로 보내는 도구예요.`],
                ['옵션 정하고 실행', `오른쪽 <em>옵션</em>${NB.kbd('Alt+S')}에서 값을 정하고 <em>실행</em>${NB.kbd('Enter')}을 눌러요. Inpainting과 모자이크는 먼저 작업대의 그림에 붓으로 자리를 칠해요.`],
                ['전후 비교', `작업대${NB.kbd('Alt+G')}에서 ${NB.kbd('C')}로 <em>나란히 · 결과 · 원본</em>을 바꿔 가며 봐요.`],
                ['저장하거나 이어 가기', `결과는 도구 폴더에 자동으로 저장돼요. 결과에 다른 도구를 이어 쓰거나, 아래 <em>거쳐 온 길</em>${NB.kbd('Alt+V')}에서 앞 단계로 돌아가 다른 도구를 써요.`],
            ]
            el.innerHTML = `<div class="pg-head"><div class="zone-head"><b>작업대</b>${NB.zoneKey('tool-stage')}<span data-help></span></div><b data-name></b><span class="meta" data-size></span>
                    <span class="right"><span data-openers></span><span class="switch" data-views></span>
                        <button type="button" tabindex="-1" class="act" data-do="tool-open" data-keep-focus>${icon('open')}열기<kbd>Ctrl+O</kbd></button>
                        <button type="button" tabindex="-1" class="act" data-do="tool-save" data-keep-focus>${icon('save')}저장<kbd>Ctrl+S</kbd></button></span></div>
                <div class="pg-body stage" tabindex="-1"></div>`
            const body = $('.pg-body', el)
            const shot = (entry, caption, paint) => `<figure><figcaption><b>${esc(caption)}</b><span class="meta">${entry.width}×${entry.height}</span></figcaption><div class="stage-cell"><div class="stage-shot" style="--ratio:${entry.width / entry.height}" ${paint ? 'data-paint' : ''}><img src="${entry.src}" alt=""></div></div></figure>`
            const draw = () => {
                if (store.session.page !== PAGE) return
                const entry = now()
                $('[data-help]', el).innerHTML = NB.helpButton('tool-help', state.help || !entry, 'tool-stage')
                $('[data-openers]', el).innerHTML = NB.openers(['tool-list', '도구'], ['tool-options', '옵션'])
                $('[data-name]', el).textContent = entry?.name ?? ''
                $('[data-size]', el).textContent = entry ? `${entry.width}×${entry.height}` : ''
                $('[data-views]', el).innerHTML = `${VIEWS.map(([key, text]) => `<button type="button" tabindex="-1" data-do="tool-view" data-arg="${key}" data-keep-focus ${key === state.view ? 'data-current' : ''}>${text}</button>`).join('')}${icon('swap')}<kbd data-zone-only="tool-stage">C</kbd>`
                $('[data-views]', el).hidden = !entry
                const focused = document.activeElement === body
                NB.guideOver(el, entry && state.help ? NB.guide('스마트 툴 쓰는 순서', GUIDE) : '', body)
                if (!entry) {
                    const list = recent()
                    state.recent = NB.clamp(state.recent, 0, Math.max(0, list.length - 1))
                    // 바로 열 수 있는 최근 생성 이미지를 안내보다 위에 둔다(안내가 길어도 화면 밖으로 밀리지 않게).
                    body.innerHTML = (list.length ? `<div class="stage-recent"><h3>최근 생성 이미지</h3><div>${list.map((result, index) =>
                        `<button type="button" tabindex="-1" data-do="tool-recent" data-arg="${index}" ${focused && index === state.recent ? 'data-cursor' : ''}><img src="${result.image}" alt="${esc(result.label)}"></button>`).join('')}</div></div>` : '') + NB.guide('스마트 툴 쓰는 순서', GUIDE)
                    return
                }
                const before = state.trail[entry.from] ?? entry
                const paints = tool().paint
                body.innerHTML = `<div class="stage-view" data-view="${state.view}">${
                    // 아직 결과가 없으면 나란히 볼 것이 없으므로 원본 한 장만 보인다.
                    state.view === 'side' && state.at ? shot(before, `${before.label} (이전)`, false) + shot(entry, entry.label, paints)
                    : state.view === 'after' ? shot(entry, entry.label, paints) : shot(state.trail[0], '원본', false)}</div>
                    ${state.busy ? `<p class="stage-busy">${esc(tool().name)} 실행 중…</p>` : paints && state.view !== 'source' ? `<p class="stage-busy">결과 그림에 포인터로 칠해요 · 붓 크기${NB.kbd('[', ']')} · 칠 지우기${NB.kbd('X')}</p>` : ''}`
                // 칠한 자리는 다시 그려도 남도록 같은 캔버스를 그림 위에 다시 올린다.
                const holder = $('[data-paint]', body)
                if (holder) {
                    state.mask ??= Object.assign(document.createElement('canvas'), { width: Math.min(1024, entry.width), height: Math.round(Math.min(1024, entry.width) * entry.height / entry.width) })
                    holder.append(state.mask)
                }
            }
            // ---- 붓: 결과 그림 위에서 눌러 끌면 칠한다 ----
            let last = null
            const point = event => { const box = state.mask.getBoundingClientRect(); return [(event.clientX - box.left) * state.mask.width / box.width, (event.clientY - box.top) * state.mask.height / box.height, state.mask.width / box.width] }
            const stroke = event => {
                const [x, y, scale] = point(event)
                const ctx = state.mask.getContext('2d')
                Object.assign(ctx, { strokeStyle: 'rgb(120 165 255)', lineCap: 'round', lineJoin: 'round', lineWidth: (optionsOf(tool().id).brush ?? 48) * scale })
                ctx.beginPath()
                ctx.moveTo(...(last ?? [x, y]))
                ctx.lineTo(x + 0.01, y)
                ctx.stroke()
                last = [x, y]
                state.painted = true
            }
            body.addEventListener('mousedown', event => { if (event.button === 0 && event.target === state.mask && !state.busy) { last = null; stroke(event) } })
            // 끄는 도중에 단계나 도구가 바뀌어 칠하던 캔버스가 사라졌으면 그만둔다.
            window.addEventListener('mousemove', event => { if (!last || !(event.buttons & 1)) return; if (state.mask?.isConnected && !state.busy) stroke(event); else last = null })
            window.addEventListener('mouseup', () => { last = null })
            // 그림 파일을 끌어다 놓으면 그 그림으로 새로 시작한다.
            el.addEventListener('dragover', event => event.preventDefault())
            el.addEventListener('drop', async event => {
                event.preventDefault()
                const picture = await NB.backend.readImage(event.dataTransfer?.files?.[0])
                if (picture) { open(picture); NB.go('tool-stage') } else NB.toast('PNG · JPG · WEBP 이미지만 열 수 있어요')
            })
            const clearMask = () => { state.mask?.getContext('2d').clearRect(0, 0, state.mask.width, state.mask.height); state.painted = false }
            const sizeBrush = by => { const options = optionsOf(tool().id); if (!('brush' in options)) return false; options.brush = NB.clamp(options.brush + by * 8, 8, 200); save(); NB.toast(`붓 크기 ${options.brush}px`) }
            NB.on('tool-open', openFile)
            NB.on('tool-save', saveResult)
            NB.on('tool-help', toggleHelp)
            NB.on('tool-view', key => { state.view = key; touch() })
            NB.on('tool-recent', index => { const result = recent()[+index]; if (result) { openResult(result); NB.go('tool-stage') } })
            NB.bind('tool-stage', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '앞·뒤 단계 보기', run: (event, key) => {
                    const by = key === 'ArrowRight' ? 1 : -1
                    if (now() && state.help) return false
                    if (now()) return goTo(state.at + by)
                    state.recent = NB.clamp(state.recent + by, 0, Math.max(0, recent().length - 1))
                    touch()
                } },
                { on: 'Enter', caps: ['Enter'], label: '실행', when: () => Boolean(now()) && !state.help, run: run },
                { on: 'Enter', caps: ['Enter'], label: '고른 이미지 열기', when: () => !now(), run: () => { const result = recent()[state.recent]; if (result) openResult(result); else openFile() } },
                { on: 'C', label: '보기 전환', when: () => Boolean(now()) && !state.help, run: () => { state.view = VIEWS[(VIEWS.findIndex(([key]) => key === state.view) + 1) % VIEWS.length][0]; touch() } },
                { on: '[', run: () => sizeBrush(-1) }, { on: ']', run: () => sizeBrush(1) },
                { on: 'X', run: () => { if (!tool().paint) return false; clearMask() } },
                { on: 'F1', run: toggleHelp },
                { on: 'Escape', caps: ['Esc'], label: '안내 닫기', when: () => state.help && Boolean(now()), run: toggleHelp },
                { on: 'Escape', caps: ['Esc'], label: '도구로', when: () => !(state.help && now()), run: () => { NB.go('tool-list') } },
            ])
            NB.bind(['tool-stage', 'tool-list', 'tool-options', 'tool-trail'], [{ on: 'Ctrl+O', run: () => { openFile() } }, { on: 'Ctrl+S', run: saveResult }])
            store.watch(['tools', 'results', 'zone', 'page'], draw)
        },
    }

    NB.blocks['tool-options'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-side')
            el.tabIndex = -1
            const form = NB.form(el, {
                read: key => key === 'consent' ? (db().consent ? 'on' : 'off') : optionsOf(db().tool)[key],
                write(key, value) { if (key === 'consent') db().consent = value === 'on'; else optionsOf(db().tool)[key] = value; save() },
            })
            NB.zone({
                name: 'tool-options', title: '옵션', letter: 'S', page: PAGE, el: () => el,
                focus() { store.flush(); draw(); (form.fields()[0] ?? el).focus() },
                leave: NB.floating(el, 'tool-stage'),
            })
            const field = ([type, key, label, config]) => type === 'emotion'
                ? `<div class="field"><span>${label}</span><div class="switch wrap" tabindex="0" data-f="${key}" data-choice aria-label="${label}">${EMOTIONS.map(name => `<button type="button" tabindex="-1" data-do="f-choice" data-arg="${name}" data-keep-focus>${name}</button>`).join('')}</div></div>`
                : F[type](key, label, config)
            let built = ''
            const draw = () => {
                if (store.session.page !== PAGE) return
                const picked = tool()
                const why = blocked()
                const signature = [picked.id, state.tags ? state.tags.length : '', Boolean(state.busy), why].join('|')
                if (signature !== built) {
                    const inside = el.contains(document.activeElement) && document.activeElement !== el
                    const held = document.activeElement?.dataset?.f
                    built = signature
                    el.innerHTML = `<div class="zone-head"><b>옵션</b>${NB.zoneKey('tool-options')}${NB.floatClose('tool-stage')}</div>
                        <div class="side-name"><b>${picked.name}</b><small>${picked.group}</small></div>
                        <p class="note">${picked.note}</p>
                        ${picked.remote ? `<div class="sect">${F.choice('consent', '외부 전송 동의', [['off', '안 함'], ['on', '동의']])}<p class="note">Hugging Face의 외부 Space로 이 그림을 보내 처리해요. NovelAI 토큰은 보내지 않아요.</p></div>` : ''}
                        ${picked.fields.length ? `<div class="sect">${picked.fields.map(field).join('')}</div>` : ''}
                        ${state.tags ? `<div class="sect"><h3>읽은 태그<span class="meta">${state.tags.length}개</span></h3><dl class="kv">${state.tags.map(([name, score]) => `<dt>${Math.round(score * 100)}%</dt><dd data-select>${esc(name)}</dd>`).join('')}</dl>
                            <div class="acts"><button type="button" tabindex="0" data-tab class="act" data-do="tool-copy">태그 복사</button></div></div>` : ''}
                        <div class="side-foot">${why && !state.busy ? `<p class="note">${why}</p>` : picked.cost === 'Anlas' ? '<p class="note">Anlas가 들어요. 실제 비용은 실행 전에 NovelAI가 알려 줘요(초안은 계산하지 않아요).</p>' : ''}
                            <button type="button" tabindex="0" data-tab class="primary" data-do="tool-run" ${why ? 'aria-disabled="true"' : ''}>${state.busy ? '실행 중…' : '실행'}<kbd>Enter</kbd></button></div>`
                    // 새로 만든 칸에 값을 먼저 적은 뒤 포커스를 돌려놓는다(포커스가 있는 칸은 다시 적지 않으므로).
                    form.paint()
                    if (inside) ($(`[data-f="${held}"]`, el) ?? form.fields()[0] ?? el).focus()
                }
                form.paint()
            }
            NB.on('tool-run', run)
            NB.on('tool-copy', () => { navigator.clipboard?.writeText(state.tags.map(([name]) => name).join(', ')).catch(() => {}); NB.toast('태그를 복사했어요') })
            NB.formKeys('tool-options', form, { back: 'tool-stage', backLabel: '작업대로', enterLabel: '실행', enter: () => run() })
            store.watch(['tools', 'page'], draw)
        },
    }

    NB.blocks['tool-trail'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-band')
            el.tabIndex = -1
            NB.zone({ name: 'tool-trail', title: '거쳐 온 길', letter: 'V', page: PAGE, el: () => el, focus() { el.focus(); touch() } })
            NB.digitFree.push('tool-trail')
            const draw = () => {
                if (store.session.page !== PAGE) return
                const focused = document.activeElement === el
                el.innerHTML = `<div class="zone-head"><b>거쳐 온 길</b>${NB.zoneKey('tool-trail')}</div>${state.trail.length
                    ? `<div class="trail no-bar" data-wheel-x>${state.trail.map((entry, index) => `${index ? `<i>${icon('chevron')}</i>` : ''}<button type="button" tabindex="-1" data-do="tool-step" data-arg="${index}" ${index === state.at ? 'data-current' : ''} ${focused && index === state.at ? 'data-cursor' : ''}><img src="${entry.src}" alt=""><span>${esc(entry.label)}${entry.from !== Math.max(0, index - 1) ? `<small>${esc(state.trail[entry.from].label)}에서</small>` : ''}</span></button>`).join('')}</div>
                        <span class="meta trail-note">자동 저장 · 도구 폴더</span>`
                    : '<p class="none trail-none">이미지를 열면 거쳐 온 단계가 여기에 놓여요</p>'}`
                $('[data-current]', el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
            const drop = () => {
                if (state.at <= 0) { NB.toast('원본은 지울 수 없어요'); return }
                // 실행 중이던 요청은 버린다(단계 번호가 바뀐 뒤에 결과가 엉뚱한 단계에 이어지지 않게).
                state.busy?.cancel()
                state.busy = null
                const index = state.at
                state.trail.splice(index, 1)
                // 지운 단계에서 이어진 단계는 지운 단계의 앞 단계에 잇고, 뒤 단계들의 번호를 당긴다.
                for (const entry of state.trail) entry.from = entry.from === index ? Math.max(0, index - 1) : entry.from > index ? entry.from - 1 : entry.from
                goTo(index - 1)
            }
            NB.on('tool-step', index => goTo(+index))
            NB.bind('tool-trail', [
                { on: ['ArrowLeft', 'ArrowRight'], caps: ['← →'], label: '단계 고르기', run: (event, key) => goTo(state.at + (key === 'ArrowRight' ? 1 : -1)) },
                { on: 'Delete', label: '이 단계 지우기', run: drop },
                { on: 'Enter', label: '작업대로', run: () => { NB.go('tool-stage') } },
                { on: 'Escape', run: () => { NB.go('tool-stage') } },
            ])
            store.watch(['tools', 'zone', 'page'], draw)
        },
    }
})(window.NB)
