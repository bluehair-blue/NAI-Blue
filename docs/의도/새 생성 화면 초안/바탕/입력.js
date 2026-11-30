// 키보드 단축키와 포인터 클릭을 단일 경로로 처리한다. 각 블록은 자신의 단축키를 키맵에 등록하고,
// 하단 단축키 안내 줄도 같은 키맵에서 생성하므로 안내와 실제 동작이 어긋나지 않는다.
// 실제 앱에서는 shortcut 스토어와 useShortcuts 훅으로 대체한다.
;(NB => {
    const { $, $$ } = NB
    const zones = []        // 키보드 포커스 대상 블록: { name, title, letter, page, el(), focus(), rest(), leave() }
    const bindings = []     // { zones, on, run, caps, label, when }
    const actions = {}      // data-do="이름" 클릭(data-dbl은 더블클릭) 핸들러
    let current = ''

    /** `page` is the screen the block lives on (default 'images'; '*' is every screen that has blocks, which is what the edit sheet uses;
     *  'any' is a panel floating over every screen, which has no `letter` and so no Alt key of its own).
     *  `el()` is the element whose focus means "the user is in this block"; `focus()` moves there (opening what it must).
     *  `rest()` is a plain focus with no side effect: used when a click lands on an empty spot of the block, and, for the
     *  one zone marked `home`, when focus has fallen out of every block.
     *  `leave()` is for a block that opens over something: going to it again while already in it closes it (return false when there is nothing to close). */
    NB.zone = def => zones.push(def)
    const onPage = zone => zone.page === 'any' || (zone.page === '*' ? NB.blockPages.includes(NB.store.session.page) : (zone.page ?? 'images') === NB.store.session.page)
    const homeZone = () => zones.find(zone => zone.home && onPage(zone))
    /** Screens the edit sheet opens on (the blocks marked '*'). */
    NB.blockPages = ['images']
    // 좁은 창에서 겹쳐 뜨는 블록은 자신이 활성일 때만 보인다. body[data-zone]과 블록의 data-here가 그 표시이며,
    // 포커스를 받으려면 먼저 보여야 하므로 이동 직전(NB.go)에도 붙인다.
    const mark = name => {
        document.body.dataset.zone = name
        for (const zone of zones) zone.el()?.toggleAttribute('data-here', zone.name === name)
    }
    // 중첩된 블록(예: 시트 안의 조합 블록)에서는 가장 안쪽 블록을 현재 영역으로 판정한다.
    NB.zoneOf = el => {
        const inside = zones.filter(zone => zone.el()?.contains(el))
        return inside.find(zone => inside.every(other => other.el().contains(zone.el())))?.name ?? ''
    }
    NB.currentZone = () => current
    /** Every key the legend can show, for a list of shortcuts: [{ page, title, label, keys }] in block order. */
    NB.keymap = () => zones.flatMap(zone => [
        ...zone.letter ? [{ page: zone.page ?? 'images', title: zone.title, label: '이 블록으로 이동', keys: [`Alt+${zone.letter}`] }] : [],
        ...bindings.filter(binding => binding.label && binding.zones.includes(zone.name)).map(binding => ({ page: zone.page ?? 'images', title: zone.title, label: binding.label, keys: binding.caps ?? binding.on.map(String) })),
    ])
    /** Blocks that do not use the number keys themselves, so a bare number can switch screens there (the browser keeps Ctrl+number). */
    NB.digitFree = []
    /** The key badge shown in a block's corner. Lit when the user is in that block; clicking it goes there
     *  (`press` false leaves the clicking to the button the badge sits in). */
    NB.zoneKey = (name, press = true) => {
        const zone = zones.find(entry => entry.name === name)
        return zone?.letter ?`<kbd class="zone-key" data-zone-key="${name}" ${press ? `data-do="go" data-arg="${name}"` : ''} ${name === current ? 'data-current' : ''}>Alt+${zone.letter}</kbd>` : ''
    }
    /** `again` is true when the user asked for it (the block's key, or a click on something that goes there): only then
     *  does asking for the block one is already in close it. Code that just needs to be in a block never closes it. */
    NB.go = (name, again = false) => {
        const zone = zones.find(entry => entry.name === name)
        if (!zone || !onPage(zone)) return false
        // 사용자가 이미 해당 블록에 있으면서 트리거를 다시 누른 경우, 오버레이(드로어) 블록이면 닫는다.
        if (again && name === current && zone.leave && zone.leave() !== false) return true
        mark(name)
        zone.focus()
        syncZone()
        return true
    }
    /** Goes to the block that is the keyboard's resting place on this screen. False when the screen has none. */
    NB.goHome = () => { const zone = homeZone(); return zone ? NB.go(zone.name) : false }
    /**
     * `on` is a key name such as 'Enter', 'Ctrl+A', 'Alt+ArrowUp', 'Shift+Tab', 'Space', 'V', or a RegExp over that name.
     * `run(event, key)` may return false to say "not mine", which lets the next binding or the browser have the key.
     * A binding with `label` shows in the legend of its zone, drawn with `caps` (default: its `on` names).
     */
    NB.bind = (zone, list) => list.forEach(item => bindings.push({ ...item, zones: [].concat(zone), on: [].concat(item.on) }))
    /** `run(arg, element, event)` runs when an element with `data-do="name"` is clicked, or one with `data-dbl="name"` is double-clicked
     *  (the second click then runs the `data-dbl` action instead of `data-do`). */
    NB.on = (name, run) => { actions[name] = run }

    const keyName = event => {
        const code = event.code || ''
        const key = /^Key[A-Z]$/.test(code) ? code.slice(3)
            : /^Digit\d$/.test(code) ? code.slice(5)
            : code === 'Period' || event.key === '.' ? '.'
            : code === 'Slash' ? '/'
            : event.key === ' ' ? 'Space'
            : event.key
        return `${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Shift+' : ''}${key}`
    }
    NB.keyName = keyName
    const matching = (zone, key) => bindings.filter(binding =>
        binding.zones.includes(zone) && (!binding.when || binding.when()) && binding.on.some(pattern => typeof pattern === 'string' ? pattern === key : pattern.test(key)))

    // ---- 단축키 표기를 보이는 방식 ----------------------------------------------
    // 늘 보임 · Alt를 누르는 동안 · 키보드를 쓸 때. 고른 방식은 설정 화면의 값과 같은 자리(db.settings.keyHints)에 저장된다.
    // 숨은 동안은 html[data-keys-hidden]이 붙고, 표기의 모양은 부품.css가 자리를 그대로 둔 채 바꾼다(배치가 밀리지 않게).
    NB.hintModes = [['always', '늘 보임'], ['alt', 'Alt 누르는 동안'], ['keyboard', '키보드 쓸 때']]
    const hintMode = () => NB.store.db.settings?.keyHints ?? 'always'
    let altPeek = false     // Alt를 누르고 있는 중
    let byKeyboard = false  // 마지막으로 쓴 것이 탐색 키(마우스 버튼이 아니라)
    const isAltKey = event => event.key === 'Alt' || event.code === 'AltLeft' || event.code === 'AltRight'
    const paintHints = () => {
        const mode = hintMode()
        const shown = mode === 'always' || (mode === 'alt' ? altPeek : byKeyboard)
        document.documentElement.dataset.keys = mode
        document.documentElement.toggleAttribute('data-keys-hidden', !shown)
    }
    NB.setHintMode = mode => {
        ;(NB.store.db.settings ??= {}).keyHints = mode
        paintHints()
        NB.store.changed('settings', 'legend')
    }
    const typingIn = el => Boolean(el?.matches?.('input:not([type="range"]), textarea, [contenteditable="true"]'))
    const steersByKeyboard = event => !['Alt', 'Control', 'Shift', 'Meta'].includes(event.key)
        && (/^(Tab|Escape|F\d\d?)$/.test(event.key) || event.altKey || event.ctrlKey || (event.key.startsWith('Arrow') && !typingIn(document.activeElement)))
    const watchHints = () => {
        document.addEventListener('keydown', event => {
            if (isAltKey(event) && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
                // Alt만 눌렀다 떼면 브라우저·창의 메뉴로 포커스가 빠진다.
                event.preventDefault()
                if (hintMode() === 'alt' && !altPeek) { altPeek = true; paintHints() }
                return
            }
            if (steersByKeyboard(event) && !byKeyboard) { byKeyboard = true; paintHints() }
        }, true)
        const dropAlt = () => { if (altPeek) { altPeek = false; paintHints() } }
        document.addEventListener('keyup', event => { if (isAltKey(event)) { event.preventDefault(); dropAlt() } }, true)
        window.addEventListener('blur', dropAlt)
        document.addEventListener('mousedown', () => { if (byKeyboard) { byKeyboard = false; paintHints() } }, true)
        NB.on('key-hints', NB.setHintMode)
        NB.bind('*', [{ on: 'Ctrl+/', run: () => {
            const modes = NB.hintModes.map(([mode]) => mode)
            NB.setHintMode(modes[(modes.indexOf(hintMode()) + 1) % modes.length])
        } }])
        // 백업 복원처럼 설정이 통째로 바뀌어도 따라간다.
        NB.store.watch(['settings'], paintHints)
        paintHints()
    }
    // 안내 줄 오른쪽 끝의 방식 스위치는 어느 방식에서든 보인다.
    // 세 방식을 나란히 두면 안내 줄이 두 줄로 넘쳐서, 지금 방식만 보이고 누를 때마다 다음 방식으로 넘어간다(세 방식을 한눈에 고르는 칸은 설정 화면에 있다).
    const hintSwitch = () => {
        const index = Math.max(0, NB.hintModes.findIndex(([mode]) => mode === hintMode()))
        const [next] = NB.hintModes[(index + 1) % NB.hintModes.length]
        return `<span class="key-mode">키 표기<button type="button" tabindex="-1" data-do="key-hints" data-arg="${next}" data-keep-focus>${NB.hintModes[index][1]}${NB.icon('swap')}${NB.kbd('Ctrl+/')}</button></span>`
    }

    // ---- 현재 블록과 하단 단축키 안내 줄 --------------------------------------
    // 단일 키에 대응하는 항목은 클릭으로도 실행할 수 있고, 방향키 묶음처럼 복수 키인 항목은 텍스트로만 표시한다.
    // 현재 활성 블록의 UI 버튼·스위치에 이미 <kbd>로 드러난 단축키는 중복 안내하지 않고, 표면에 보이지 않는 숨은 단축키만 남긴다.
    const normKey = key => key === 'Escape' ? 'Esc' : String(key).trim()
    const visibleUiKeys = zone => {
        const root = zone?.el?.()
        const shown = new Set()
        if (!root) return shown
        for (const kbd of $$('kbd', root)) {
            if (kbd.closest('[data-legend]') || kbd.offsetParent === null) continue
            const style = getComputedStyle(kbd)
            if (style.display === 'none' || style.visibility === 'hidden') continue
            const only = kbd.closest('[data-zone-only]')
            if (only && only.dataset.zoneOnly !== zone.name) continue
            if (kbd.closest(`[data-zone-off="${zone.name}"]`)) continue
            const text = normKey(kbd.textContent)
            if (text) shown.add(text)
        }
        return shown
    }
    const isShownInUi = (binding, shown) => {
        if (!shown.size) return false
        const caps = (binding.caps ?? binding.on).map(normKey)
        if (caps.length && caps.every(key => shown.has(key))) return true
        if (binding.on.length && binding.on.every(pattern => typeof pattern === 'string' && shown.has(normKey(pattern)))) return true
        return false
    }
    const pressable = binding => binding.on.length === 1 && typeof binding.on[0] === 'string'
    const legendHtml = zone => {
        const shown = visibleUiKeys(zone)
        const claimed = new Set()
        const items = bindings.filter(binding => {
            if (!binding.label || !binding.zones.includes(zone?.name) || (binding.when && !binding.when())) return false
            if (isShownInUi(binding, shown)) return false
            const sig = (binding.caps ?? binding.on).map(normKey).join('|')
            if (claimed.has(sig)) return false
            claimed.add(sig)
            return true
        }).map(binding => {
            // 버튼·블록 제목과 동일하게 '동작 이름 → 단축키' 순서로 표시한다.
            const text = `${binding.label}${NB.kbd(...(binding.caps ?? binding.on))}`
            return pressable(binding) ? `<button type="button" tabindex="-1" data-do="legend" data-arg="${bindings.indexOf(binding)}">${text}</button>` : `<span>${text}</span>`
        }).join('')
        return `<b>${zone?.title ?? ''}</b>${items}${hintSwitch()}`
    }
    let probe = null
    const renderLegend = () => {
        const zone = zones.find(entry => entry.name === current)
        for (const el of $$('[data-legend]')) {
            // 블록을 옮길 때 안내 줄의 줄 수가 달라지면 그 위의 블록 전체가 위아래로 밀린다.
            // 지금 화면에 보이는 블록들의 안내 가운데 가장 긴 것에 맞춰 높이를 잡아 둔다.
            probe ??= Object.assign(document.createElement('div'), { className: el.className, ariaHidden: 'true', style: 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none' })
            if (!probe.isConnected) document.body.append(probe)
            probe.style.width = `${el.offsetWidth}px`
            let tallest = 0
            for (const other of zones) {
                if (!onPage(other) || !other.el()?.getClientRects().length) continue
                probe.innerHTML = legendHtml(other)
                tallest = Math.max(tallest, probe.offsetHeight)
            }
            probe.innerHTML = ''
            el.style.minHeight = tallest ? `${tallest}px` : ''
            el.innerHTML = legendHtml(zone)
        }
    }
    // 현재 포커스가 속한 화면 내 블록 이름(없으면 '')
    const here = () => {
        const zone = zones.find(entry => entry.name === NB.zoneOf(document.activeElement))
        return zone && onPage(zone) ? zone.name : ''
    }
    function syncZone() {
        const name = here()
        mark(name)
        if (name === current) return
        current = name
        for (const el of $$('[data-zone-key]')) el.toggleAttribute('data-current', el.dataset.zoneKey === name)
        NB.store.touch('zone')
    }
    const rest = name => {
        const zone = zones.find(entry => entry.name === name)
        ;(zone?.rest ?? zone?.focus)?.()
        syncZone()
    }

    NB.startInput = () => {
        // 특정 블록이 활성일 때만 켜지는 단축키 배지(data-zone-only="블록")의 흐림 규칙을 등록된 블록 목록에서 만든다(숨기면 배치가 밀린다).
        // data-zone-off="블록"은 반대로 그 블록에 있는 동안만 흐려진다(같은 키가 그 블록에서는 다른 일을 할 때).
        const idle = tail => zones.flatMap(zone => [
            `body:not([data-zone="${zone.name}"]) ${tail.replace('*', `[data-zone-only="${zone.name}"]`)}`,
            `body[data-zone="${zone.name}"] ${tail.replace('*', `[data-zone-off="${zone.name}"]`)}`,
        ]).join(',')
        document.head.append(Object.assign(document.createElement('style'), {
            textContent: `${idle('*')}{opacity:var(--key-idle)}${idle('kbd*')},${idle('* kbd')}{background-color:transparent}`,
        }))
        NB.on('go', name => NB.go(name, true))
        NB.on('legend', index => { const binding = bindings[+index]; binding?.run({ shiftKey: false, preventDefault() {} }, binding.on[0]) })
        NB.on('toast-undo', NB.undoToast)
        NB.on('toast-close', NB.hideToast)
        // 각 블록 제목 옆의 Alt+문자 단축키로 이동한다. 같은 문자를 화면별로 공유한다(Alt+A: 이미지의 폴더, 생산의 재료).
        NB.bind('*', [...new Set(zones.filter(zone => zone.letter).map(zone => zone.letter))].map(letter => ({ on: `Alt+${letter}`, run: () => {
            const zone = zones.find(entry => entry.letter === letter && onPage(entry))
            return zone ? NB.go(zone.name, true) : false
        } })))
        NB.bind('*', [{ on: 'Ctrl+Z', when: () => Boolean(NB.toast.undo), run: NB.undoToast }])
        watchHints()
        // 블록 내부 상태로 표시할 단축키 조건(when)이나 화면의 <kbd> 배지가 바뀌면 안내 줄을 갱신한다.
        NB.store.watch(['zone', 'sheet', 'history', 'page', 'step', 'view', 'gallery', 'legend'], renderLegend)

        document.addEventListener('keydown', event => {
            if (NB.overlayOpen()) return
            if (event.isComposing || event.keyCode === 229) return
            // 포커스가 모든 블록 밖에 있으면 기본 블록으로 조용히 복구한다(시트를 닫는 등 부수 동작은 수행하지 않음).
            if (!here() && homeZone()) rest(homeZone().name)
            const key = keyName(event)
            for (const binding of [...matching(current || 'page', key), ...matching('*', key)]) {
                if (binding.run(event, key) === false) continue
                event.preventDefault()
                // 이 단축키로 모달이 열렸다면 같은 키로 다시 닫을 수 있도록 여는 키를 기록해 둔다.
                if (NB.overlayOpen()) NB.overlayOpener(key)
                return
            }
        })
        document.addEventListener('focusin', () => { if (!NB.overlayOpen()) syncZone() })

        // ---- 포인터 -----------------------------------------------------------
        document.addEventListener('mousedown', event => {
            if (NB.overlayOpen() || event.button !== 0) return
            const target = event.target
            // 포커스 유지 버튼(data-keep-focus)과 경계선 클릭 시 현재 입력 포커스를 빼앗지 않는다.
            if (target.closest('[data-keep-focus], [data-split]')) { event.preventDefault(); return }
            if (target.closest('input, textarea, [data-select]')) return
            const zone = NB.zoneOf(target)
            // 블록 바깥(내비, 안내 줄)이나 현재 블록의 빈 영역을 클릭해도 기존 포커스를 유지한다.
            if (!zone || (zone === current && !target.closest('button, [tabindex]'))) event.preventDefault()
        })
        // 브라우저의 click 대신 mousedown과 mouseup이 같은 액션·인자를 가리키는지로 클릭을 판정한다.
        // 다른 블록에서 클릭하면 mousedown 시점에 블록이 전환·재렌더링되어 원본 요소가 교체되므로 click 이벤트가 발생하지 않기 때문이다.
        // 더블클릭도 같은 이유로 event.detail === 2로 판정하며, 두 번째 클릭은 포인터 아래 요소가 바뀌었더라도 처음 누른 대상에 실행한다.
        const pressOf = target => {
            // 행 내부의 버튼을 클릭한 경우는 해당 버튼 액션만 실행하고 행의 더블클릭으로 취급하지 않는다.
            const el = target.closest?.('[data-do], [data-dbl]')
            return el ? { el, name: el.dataset.do, twice: el.dataset.dbl, arg: el.dataset.arg } : null
        }
        const fire = (press, event) => { if (press?.name) actions[press.name]?.(press.arg, press.el, event) }
        let armed = false   // 현재 화면에서 시작한 정상 클릭인지 여부(모달을 닫는 클릭이나 창 밖 드래그 진입 제외)
        let down = null
        let first = null
        document.addEventListener('mousedown', event => {
            armed = event.button === 0 && !NB.overlayOpen()
            down = armed ? pressOf(event.target) : null
        }, true)
        document.addEventListener('mouseup', event => {
            if (event.button !== 0) return
            const began = armed
            const from = down
            armed = false
            down = null
            if (!began || NB.overlayOpen()) return
            const zone = NB.zoneOf(event.target)
            const up = pressOf(event.target)
            const pressed = from && up && from.name === up.name && from.twice === up.twice && from.arg === up.arg ? up : null
            if (event.detail === 2 && first) actions[first.twice]?.(first.arg, first.el, event)
            else fire(pressed, event)
            first = pressed?.twice && event.detail === 1 ? pressed : null
            // 다른 블록의 빈 영역을 클릭해 포커스가 빠진 경우 해당 블록에 포커스를 복구한다.
            if (zone && !NB.overlayOpen() && !NB.zoneOf(document.activeElement)) rest(zone)
        })
        // 키보드(Enter, Space)로 활성화한 버튼은 포인터 이벤트가 없으므로 click(detail === 0)으로 처리한다.
        document.addEventListener('click', event => { if (event.detail === 0 && !NB.overlayOpen()) fire(pressOf(event.target), event) })
        // 썸네일 클릭 시 미세한 움직임으로 네이티브 이미지 드래그가 시작되어 mouseup이 누락되는 것을 방지한다.
        document.addEventListener('dragstart', event => { if (event.target.tagName === 'IMG') event.preventDefault() })
        // 가로 스크롤 영역(data-wheel-x)은 세로 마우스 휠로도 스크롤한다.
        document.addEventListener('wheel', event => {
            const row = event.target.closest('[data-wheel-x]')
            if (!row || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || row.scrollWidth <= row.clientWidth) return
            row.scrollLeft += event.deltaY
            event.preventDefault()
        }, { passive: false })

        // 하단 안내 줄이 줄바꿈되어 두 줄 이상이 되더라도 편집 시트가 안내 줄을 가리지 않도록 높이를 CSS 변수에 동기화한다.
        const legend = $('[data-legend]')
        if (legend) new ResizeObserver(() => document.documentElement.style.setProperty('--legend', `${legend.offsetHeight}px`)).observe(legend)
        // 창 크기를 끄는 동안에는 프레임마다 한 번만 다시 잰다.
        let measuring = false
        window.addEventListener('resize', () => {
            if (measuring) return
            measuring = true
            requestAnimationFrame(() => { measuring = false; renderLegend() })
        })
        syncZone()
        renderLegend()
    }
})(window.NB)
