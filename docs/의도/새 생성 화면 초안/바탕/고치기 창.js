// 이름과 내용을 고치는 작은 창. 씬 이름, 프리셋·캐릭터의 프롬프트와 UC, 추가할 폴더의 경로에 함께 쓴다.
// Enter는 다음 칸으로 가고 마지막 칸에서 저장한다. Ctrl+Enter는 어디서든 저장한다.
;(NB => {
    const { $$, esc } = NB
    /** `fields` is [{ key, label, value, rows }]; `save(values)` returns false to keep the window open (invalid input). */
    NB.editWindow = ({ title, note, fields, save }) => {
        const el = NB.openOverlay(`<div class="panel"><p class="panel-title">${esc(title)}</p>
            ${note ? `<p class="panel-note">${esc(note)}</p>` : ''}
            ${fields.map(field => `<div class="field"><span>${esc(field.label)}</span>${field.rows
                ? `<textarea data-edit="${field.key}" rows="${field.rows}" spellcheck="false"></textarea>`
                : `<input data-edit="${field.key}" spellcheck="false" placeholder="${esc(field.placeholder ?? '')}">`}</div>`).join('')}
            <p class="panel-foot"><span>${NB.kbd('Enter')}다음 칸 · 마지막에서 저장</span><span>${NB.kbd('Ctrl+Enter')}저장</span><span>${NB.kbd('Esc')}취소</span></p></div>`,
        event => {
            if (event.key !== 'Enter' || event.shiftKey) return
            event.preventDefault()
            const index = inputs.indexOf(document.activeElement)
            if (!(event.ctrlKey || event.metaKey) && index < inputs.length - 1) { inputs[index + 1].focus(); return }
            const values = Object.fromEntries(inputs.map(input => [input.dataset.edit, input.value]))
            if (save(values) !== false) NB.closeOverlay()
        })
        const inputs = $$('[data-edit]', el)
        inputs.forEach((input, index) => { input.value = fields[index].value ?? '' })
        inputs[0].focus()
        inputs[0].setSelectionRange(inputs[0].value.length, inputs[0].value.length)
    }

    /** Name plus, for presets and characters, the prompt and UC pieces. A preset's name is written "폴더/이름". */
    NB.editItem = (kind, item, onSave) => {
        const store = NB.store
        const text = { preset: '프리셋', scene: '씬', character: '캐릭터' }[kind]
        const pieces = kind === 'scene' ? [] : [{ key: 'prompt', label: '프롬프트', value: item.prompt, rows: 2 }, { key: 'uc', label: 'UC', value: item.uc, rows: 2 }]
        NB.editWindow({
            title: text,
            fields: [{ key: 'name', label: kind === 'preset' ? '폴더/이름' : '이름', value: kind === 'preset' ? `${item.folder}/${item.name}` : item.name }, ...pieces],
            save(values) {
                const name = values.name.trim()
                if (!name) return false
                if (kind === 'preset') {
                    const slash = name.indexOf('/')
                    item.folder = slash > 0 ? name.slice(0, slash).trim() : item.folder || '미분류'
                    item.name = (slash >= 0 ? name.slice(slash + 1) : name).trim() || item.name
                    if (!item.name) return false
                } else item.name = name
                for (const piece of pieces) item[piece.key] = values[piece.key]
                onSave?.(item)
                store.changed('select')
            },
        })
    }
})(window.NB)
