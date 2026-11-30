// 설정 화면: 왼쪽 섹션 | 오른쪽 본문(양식). 섹션은 일반 · 화면 · NovelAI 계정 · 저장 위치 · 단축키이고, 값은 바꾸는 즉시 저장된다(db.settings).
// 테마, 프롬프트 글자 크기, 단축키 표기 방식은 이 초안에도 바로 적용한다. 밝은 테마의 면은 떠 있는 조절 패널로 직접 움직여 본다. 단축키 목록은 입력.js의 키맵(NB.keymap)에서 뽑으므로 화면의 키 안내와 어긋나지 않는다.
// 토큰 값은 받지 않는다(이름과 사용 여부만 저장). 실제 앱에서는 OS 보안 저장소에 둔다.
;(NB => {
    const { $, $$, esc, icon } = NB
    const F = NB.fields
    const PAGE = 'settings'
    const SECTIONS = [['general', '일반'], ['look', '화면'], ['account', 'NovelAI 계정'], ['paths', '저장 위치'], ['keys', '단축키']]
    const PAGE_NAMES = { images: '이미지', production: '생산', presets: '프리셋', characters: '캐릭터', tools: '스마트 툴', stylelab: '그림체 연구소', data: '데이터', settings: '설정', '*': '편집 시트', any: '떠 있는 패널' }
    const ON_OFF = [['off', '끄기'], ['on', '켜기']]
    const PATHS = [['output', '기본 출력'], ['scenes', '씬'], ['style', '그림체 연구소'], ['tools', '스마트 툴']]
    const seed = () => ({
        section: 'general', language: 'ko', streaming: true, delay: 0, theme: 'dark', promptSize: 16, keyHints: 'always',
        tokens: [{ id: 'k-1', name: '기본 토큰', on: true, checked: true }],
        paths: { output: 'C:/Users/User/Pictures/nai-blue', scenes: 'C:/Users/User/Pictures/nai-blue-scenes', style: 'C:/Users/User/Pictures/nai-blue-style', tools: 'C:/Users/User/Pictures/nai-blue-tools' },
        sceneFolders: true, autosave: true, format: 'png', metadata: 'embed', shortcuts: true,
    })
    const db = () => NB.store.db.settings ??= seed()
    const state = { find: '' }
    const BOOLS = ['streaming', 'sceneFolders', 'autosave', 'shortcuts']
    const touch = (...more) => NB.store.touch('settings', ...more)
    const save = () => NB.store.changed('settings')

    // ---- 밝은 테마 조절(임시) ---------------------------------------------------
    // 수치를 말로 정하기 어려워 사용자가 직접 움직여 고르는 패널. 네 값에서 면 셋과 딸린 토큰을 계산해 밝은 테마에만 덮어쓴다.
    const TUNE_DEFAULT = { base: 0.945, gap: 0.027, chroma: 0.022, hue: 265 }
    const TUNE_PRESETS = [['파스텔 블루(기본)', TUNE_DEFAULT], ['중성 웜그레이', { base: 0.95, gap: 0.025, chroma: 0.008, hue: 70 }], ['차분한 슬레이트', { base: 0.94, gap: 0.03, chroma: 0.014, hue: 245 }], ['파스텔 라벤더', { base: 0.945, gap: 0.027, chroma: 0.026, hue: 300 }]]
    const TUNE_FIELDS = [['base', '기준 밝기', 0.93, 0.98, 0.005], ['gap', '면 사이 간격', 0.02, 0.045, 0.001], ['chroma', '채도', 0.005, 0.03, 0.001], ['hue', '색상', 0, 360, 5]]
    /** The light surfaces and what hangs on them, from the panel's four numbers (토큰.css holds the result for TUNE_DEFAULT). */
    const lightTokens = ({ base, gap, chroma, hue }) => {
        const view = base - 2 * gap
        const at = (lightness, amount) => `${lightness.toFixed(3)} ${amount.toFixed(3)} ${Math.round(hue)}`
        // 그림이 놓이는 보는 면은 정한 채도의 절반 이하로 묶는다. 흐린 글자는 보는 면을 따라 내려가 가장 어두운 면에서도 4.5:1을 지킨다.
        return {
            background: at(base - gap, chroma), canvas: at(view, Math.min(chroma / 2, 0.012)), card: at(base, chroma * 0.6), foreground: at(0.255, 0.045),
            muted: at(view - 0.02, chroma + 0.006), 'muted-foreground': at(view - 0.45, 0.035), accent: at(view - 0.04, chroma + 0.03),
            border: at(view - 0.09, chroma + 0.005), input: at(view - 0.17, chroma + 0.012),
        }
    }
    const lightCss = tune => `:root[data-theme="light"] {\n${Object.entries(lightTokens(tune)).map(([name, value]) => `  --${name}: ${value};`).join('\n')}\n}`
    const tuneNow = () => db().lightTune ?? TUNE_DEFAULT
    // 스타일시트들 뒤에 붙어 같은 선택자의 토큰.css 값을 이긴다. 기본값이면 비워 토큰.css를 그대로 쓴다.
    const tuneStyle = document.head.appendChild(document.createElement('style'))
    const applyTune = () => { tuneStyle.textContent = db().lightTune ? lightCss(db().lightTune) : '' }
    const isLight = () => document.documentElement.dataset.theme === 'light'
    let tunePanel = null

    /** Makes the look settings take effect on this page. */
    const apply = () => {
        const { theme, promptSize } = db()
        const light = theme === 'light' || (theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches)
        if (light) document.documentElement.dataset.theme = 'light'; else delete document.documentElement.dataset.theme
        document.documentElement.style.setProperty('--prompt-size', `${promptSize}px`)
        applyTune()
        if (!light) tunePanel?.close()
    }

    NB.blocks['set-menu'] = {
        mount(el) {
            // 예전 저장본에는 뒤에 생긴 값(단축키 표기 등)이 없다.
            NB.store.db.settings = { ...seed(), ...NB.store.db.settings }
            NB.menuBlock(el, {
                name: 'set-menu', page: PAGE, title: '섹션', home: 'set-main', homeLabel: '본문으로', topics: ['settings'],
                rows: () => SECTIONS.map(([id, label]) => ({ id, label, meta: id === 'account' ? `토큰 ${db().tokens.length}` : '' })),
                current: () => db().section,
                choose: id => { db().section = id; state.find = ''; NB.store.changed('settings', 'legend') },
            })
            NB.digitFree.push('set-menu')
            // 저장된 화면 설정은 설정 화면을 열지 않아도 적용돼 있어야 한다.
            NB.store.watch(['page'], apply)
        },
    }

    NB.blocks['set-main'] = {
        mount(el) {
            const store = NB.store
            el.classList.add('pg-main', 'light')
            const form = NB.form(el, {
                read: key => key.startsWith('paths.') ? db().paths[key.slice(6)] : key.startsWith('token.') ? (db().tokens.find(token => token.id === key.slice(6))?.on ? 'on' : 'off') : BOOLS.includes(key) ? (db()[key] ? 'on' : 'off') : db()[key],
                write(key, value) {
                    if (key === 'keyHints') return NB.setHintMode(value)
                    if (key.startsWith('paths.')) db().paths[key.slice(6)] = value
                    else if (key.startsWith('token.')) { const token = db().tokens.find(entry => entry.id === key.slice(6)); if (token) token.on = value === 'on' }
                    else db()[key] = BOOLS.includes(key) ? value === 'on' : value
                    apply()
                    save()
                },
            })
            NB.zone({ name: 'set-main', get title() { return SECTIONS.find(([id]) => id === db().section)[1] }, letter: 'Z', page: PAGE, home: true, el: () => el, focus() { store.flush(); draw(); (form.fields()[0] ?? body).focus() }, rest() { body.focus() } })
            el.innerHTML = `<div class="pg-head"><div class="zone-head"><b data-title></b>${NB.zoneKey('set-main')}</div><span class="meta" data-meta></span><span class="right">${NB.openers(['set-menu', '섹션'])}</span></div><div class="pg-body" tabindex="-1"></div>`
            const body = $('.pg-body', el)
            const tab = (action, label, more = '', arg = '') => `<button type="button" tabindex="0" data-tab class="act ${more}" data-do="${action}" data-arg="${arg}">${label}</button>`
            const keyRows = () => {
                const needle = state.find.trim().toLowerCase()
                const order = Object.keys(PAGE_NAMES)
                const rows = NB.keymap().filter(row => !needle || `${row.title} ${row.label} ${row.keys.join(' ')}`.toLowerCase().includes(needle)).sort((a, b) => order.indexOf(a.page) - order.indexOf(b.page))
                let page, zone
                return rows.map(row => `${row.page !== page ? `<h3 class="keys-page">${PAGE_NAMES[page = row.page] ?? row.page}</h3>` : ''}${`${row.page}|${row.title}` !== zone ? `<h4 class="keys-zone">${esc((zone = `${row.page}|${row.title}`, row.title))}</h4>` : ''}
                    <div class="keys-row"><span>${esc(row.label)}</span><span>${NB.kbd(...row.keys)}</span></div>`).join('') || '<p class="none">찾는 단축키가 없어요</p>'
            }
            const BODIES = {
                general: () => `<div class="sect">${F.choice('language', '언어', [['ko', '한국어'], ['en', 'English'], ['ja', '日本語']])}</div>
                    <div class="sect"><h3>생성</h3>${F.choice('streaming', '만드는 중인 그림 미리 보기(Streaming)', ON_OFF)}${F.number('delay', '요청 사이 기본 대기', { min: 0, max: 5000, inc: 100, unit: 'ms' })}
                        <p class="note">대량 생산의 이미지 간 대기는 생산 화면의 실행 규칙에서 따로 정해요.</p></div>
                    <div class="sect"><h3>앱</h3><div class="f-row"><span class="set-version">NAI Blue 1.5.1</span>${tab('set-update', '업데이트 확인')}</div></div>`,
                look: () => `<div class="sect">${F.choice('theme', '테마', [['dark', '어둡게'], ['light', '밝게'], ['system', '시스템']])}${F.number('promptSize', '프롬프트 글자 크기', { min: 12, max: 24, inc: 1, unit: 'px' })}
                    <div class="field"><span>미리 보기</span><textarea rows="2" readonly tabindex="-1" spellcheck="false">masterpiece, very aesthetic, 1girl, silver hair, reading book</textarea></div></div>
                    <div class="sect"><h3>단축키 표기</h3>${F.choice('keyHints', '보이는 방식', NB.hintModes)}
                        <p class="note">늘 보이지 않게 하면 평소에는 키 표기가 흐려져요. Alt를 잠깐 누르고 있거나 키보드로 옮겨 다니면 또렷해져요. 화면 맨 아래 오른쪽 스위치나 Ctrl+/로도 바꿀 수 있어요.</p></div>
                    ${isLight() ? `<div class="sect"><h3>밝은 테마 조절</h3><div class="acts">${tab('tune-open', '조절 패널')}<span class="note">밝기와 색을 직접 움직여 보는 임시 패널이에요. 다른 화면으로 가도 떠 있어요.</span></div></div>` : ''}`,
                account: () => `<div class="sect"><h3>NovelAI API 토큰<span class="meta">${db().tokens.length}개</span></h3>
                        ${db().tokens.map(token => `<div class="set-token"><b>${esc(token.name)}</b><span class="note">${token.checked ? '확인됨' : '확인 필요'}</span>${F.choice(`token.${token.id}`, '', [['off', '쉬기'], ['on', '사용']])}${tab('set-token-check', '다시 확인', '', token.id)}${tab('set-token-drop', '삭제', 'danger', token.id)}</div>`).join('') || '<p class="none">저장된 토큰이 없어요</p>'}
                        <div class="acts">${tab('set-token-add', `${icon('plus')}토큰 추가`, 'strong')}<span class="note">토큰은 OS 보안 저장소에 두고 화면에 다시 보여 주지 않아요. 여러 개를 켜 두면 번갈아 써요.</span></div></div>`,
                paths: () => `<div class="sect"><h3>폴더</h3>${PATHS.map(([key, label]) => F.folder(`paths.${key}`, label)).join('')}${F.choice('sceneFolders', '씬마다 폴더 만들기', ON_OFF)}</div>
                    <div class="sect"><h3>파일</h3>${F.choice('autosave', '자동 저장', ON_OFF)}${F.choice('format', '이미지 형식', [['png', 'PNG'], ['webp', 'WebP']])}
                        ${F.choice('metadata', '생성 정보(메타데이터)', [['embed', '이미지에 포함'], ['sidecar', '사이드카 파일만'], ['clean-sidecar', '깨끗한 이미지 + 사이드카'], ['clean', '깨끗한 이미지만']])}</div>`,
                keys: () => `<div class="sect">${F.choice('shortcuts', '단축키 쓰기', ON_OFF)}
                        <label class="pg-find keys-find">${icon('search')}<input data-keys-find data-tab placeholder="이름이나 키로 찾기" spellcheck="false" aria-label="단축키 찾기"><kbd data-zone-only="set-main">/</kbd></label>
                        <p class="note">화면 아래의 키 안내와 같은 정의에서 뽑은 목록이에요. 키를 바꾸는 기능은 이 초안에 없어요.</p></div>
                    <div class="keys-list" data-keys></div>`,
            }
            let built = ''
            const draw = () => {
                if (store.session.page !== PAGE) return
                const section = db().section
                const signature = [section, db().tokens.map(token => token.id + token.checked).join(), isLight()].join('|')
                $('[data-title]', el).textContent = SECTIONS.find(([id]) => id === section)[1]
                $('[data-meta]', el).textContent = '바꾸면 바로 저장돼요'
                if (signature !== built) {
                    const active = document.activeElement
                    const mark = body.contains(active) ? (active.dataset.f ? `[data-f="${active.dataset.f}"]` : active.dataset.do ? `[data-do="${active.dataset.do}"]` : '') : ''
                    built = signature
                    body.innerHTML = `<div class="set-form">${BODIES[section]()}</div>`
                    form.paint()
                    if (mark) ($(mark, body) ?? form.fields()[0] ?? body).focus()
                }
                const keys = $('[data-keys]', body)
                if (keys) keys.innerHTML = keyRows()
                $('[data-do="tune-open"]', body)?.toggleAttribute('data-current', !tunePanel.el.hidden)
                form.paint()
            }
            el.addEventListener('input', event => { if (event.target.matches('[data-keys-find]')) { state.find = event.target.value; touch() } })
            NB.on('set-update', () => NB.toast('최신 버전이에요'))
            NB.on('set-token-add', () => NB.editWindow({ title: '토큰 추가', note: '이 초안은 토큰 값을 받지 않아요. 실제 앱에서는 여기에 토큰을 붙여 넣으면 보안 저장소에 저장돼요.', fields: [{ key: 'name', label: '이 토큰의 이름', value: `토큰 ${db().tokens.length + 1}` }], save: values => {
                if (!values.name.trim()) return false
                db().tokens.push({ id: NB.uid('k'), name: values.name.trim(), on: true, checked: true })
                save()
            } }))
            NB.on('set-token-check', id => { const token = db().tokens.find(entry => entry.id === id); if (token) { token.checked = true; save(); NB.toast(`${token.name} · 쓸 수 있는 토큰이에요`) } })
            NB.on('set-token-drop', id => { const token = db().tokens.find(entry => entry.id === id); if (token) NB.confirm(`${token.name}을(를) 삭제할까요?`, '보안 저장소에서도 지워져요.', '삭제', () => { db().tokens = db().tokens.filter(entry => entry !== token); save(); NB.go('set-main') }) })
            NB.formKeys('set-main', form, { back: 'set-menu', backLabel: '섹션으로' })
            NB.bind('set-main', [{ on: '/', when: () => db().section === 'keys', run: () => { if (document.activeElement?.matches('input')) return false; $('[data-keys-find]', body)?.focus() } }])
            tunePanel = mountTunePanel()
            NB.on('tune-open', () => { if (tunePanel.el.hidden) tunePanel.open(); else tunePanel.close(); touch() })
            store.watch(['settings', 'page'], draw)
        },
    }

    /** The floating light-theme tuning panel: its own block on every screen (no Alt key), keys as in any form (↑ ↓ value, Tab next). */
    const mountTunePanel = () => {
        const store = NB.store
        const el = Object.assign(document.createElement('aside'), { className: 'light-tune', hidden: true, tabIndex: -1 })
        el.setAttribute('aria-label', '밝은 테마 조절')
        const nudge = `<span class="nudge"><button type="button" tabindex="-1" data-do="f-nudge" data-arg="-1" data-keep-focus>${icon('minus', '줄이기')}</button><button type="button" tabindex="-1" data-do="f-nudge" data-arg="1" data-keep-focus>${icon('plus', '늘리기')}</button></span>`
        el.innerHTML = `<div class="zone-head"><b>밝은 테마 조절</b><button type="button" tabindex="-1" class="icon-btn" data-do="tune-open">${icon('close', '닫기')}</button></div>
            ${TUNE_FIELDS.map(([key, label, min, max, inc]) => `<div class="field"><span>${label}</span><div class="f-row"><input type="range" data-f="${key}" data-num data-min="${min}" data-max="${max}" data-inc="${inc}" min="${min}" max="${max}" step="${inc}" aria-label="${label}"><output data-out="${key}"></output>${nudge}</div></div>`).join('')}
            <div class="field"><span>미리 정한 값</span><div class="acts">${TUNE_PRESETS.map(([name], index) => `<button type="button" tabindex="0" data-tab class="act" data-do="tune-preset" data-arg="${index}">${name}</button>`).join('')}</div></div>
            <div class="acts"><button type="button" tabindex="0" data-tab class="act" data-do="tune-copy">지금 값을 CSS로 복사</button><button type="button" tabindex="0" data-tab class="act" data-do="tune-open">패널 닫기</button></div>
            <p class="note">보는 면의 채도는 정한 채도의 절반 이하예요.</p>`
        document.body.append(el)
        const paint = () => {
            if (el.hidden) return
            form.paint()
            const now = tuneNow()
            for (const [key] of TUNE_FIELDS) $(`[data-out="${key}"]`, el).textContent = key === 'hue' ? Math.round(now.hue) : now[key].toFixed(3)
            for (const button of $$('[data-do="tune-preset"]', el)) {
                const values = TUNE_PRESETS[+button.dataset.arg][1]
                button.toggleAttribute('data-current', TUNE_FIELDS.every(([key]) => Math.abs(values[key] - now[key]) < 1e-9))
            }
        }
        const form = NB.form(el, {
            read: key => tuneNow()[key],
            write(key, value, typing) {
                db().lightTune = { ...tuneNow(), [key]: value }
                applyTune()
                paint()
                // 끄는 동안은 글 칸을 칠 때처럼 무거운 블록을 건너뛰고, 멈추면 한 번 다시 그린다.
                if (typing) store.typed(); else save()
            },
        })
        let back = ''
        el.addEventListener('focusin', event => {
            const from = NB.zoneOf(event.relatedTarget)
            if (from && from !== 'light-tune') back = from
        })
        const leave = () => NB.go(back) || NB.goHome()
        NB.zone({ name: 'light-tune', title: '밝은 테마 조절', page: 'any', el: () => el, focus() { form.fields()[0].focus() }, rest() { el.focus() } })
        NB.bind('light-tune', [{ on: 'Escape', caps: ['Esc'], label: '돌아가기', run: leave }])
        NB.formKeys('light-tune', form, {})
        NB.on('tune-preset', index => {
            const values = TUNE_PRESETS[+index][1]
            if (values === TUNE_DEFAULT) delete db().lightTune; else db().lightTune = { ...values }
            applyTune()
            paint()
            save()
        })
        NB.on('tune-copy', () => navigator.clipboard.writeText(lightCss(tuneNow())).then(() => NB.toast('면과 글자 토큰 아홉 개를 CSS로 복사했어요. 토큰.css 밝은 테마의 같은 이름 값과 바꿔요'), () => NB.toast('복사하지 못했어요. 브라우저가 클립보드를 막았어요')))
        store.watch(['settings'], paint)
        return {
            el,
            open() { el.hidden = false; paint(); NB.go('light-tune') },
            close() {
                if (el.hidden) return
                const inside = el.contains(document.activeElement)
                el.hidden = true
                if (inside) leave()
            },
        }
    }
})(window.NB)
