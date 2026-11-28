// 이름과 내용을 고치는 작은 창. 씬 이름, 프리셋·캐릭터의 프롬프트와 UC, 추가할 폴더의 경로에 함께 쓴다.
// Enter는 다음 칸으로 가고 마지막 칸에서 저장한다. Ctrl+Enter와 Ctrl+S는 어디서든 저장한다(Ctrl+S로 띄운 '프리셋으로 저장' 창에서 Ctrl+S를 또 누르면 취소가 아니라 저장이다). 포인터로는 아래의 취소·저장 버튼을 누른다.
;(NB => {
    const { $$, esc } = NB
    /** `fields` is [{ key, label, value, rows }]; `save(values)` returns false to keep the window open (invalid input). `cancel` runs when it closes unsaved. */
    NB.editWindow = ({ title, note, fields, save, cancel }) => {
        let saved = false
        const el = NB.openOverlay(`<div class="panel"><p class="panel-title">${esc(title)}</p>
            ${note ? `<p class="panel-note">${esc(note)}</p>` : ''}
            ${fields.map(field => `<div class="field"><span>${esc(field.label)}</span>${field.rows
                ? `<textarea data-edit="${field.key}" rows="${field.rows}" spellcheck="false"></textarea>`
                : `<input data-edit="${field.key}" spellcheck="false" placeholder="${esc(field.placeholder ?? '')}">`}</div>`).join('')}
            <p class="panel-foot"><span>다음 칸 · 마지막에서 저장${NB.kbd('Enter')}</span>
                <button type="button" class="act" data-edit-cancel>취소<kbd>Esc</kbd></button><button type="button" class="act" data-edit-save>저장<kbd>Ctrl+Enter</kbd></button></p></div>`,
        event => {
            if (NB.keyName(event) === 'Ctrl+S') { event.preventDefault(); submit(); return true }
            if (event.key !== 'Enter' || event.shiftKey) return
            event.preventDefault()
            const index = inputs.indexOf(document.activeElement)
            if (!(event.ctrlKey || event.metaKey) && index >= 0 && index < inputs.length - 1) { inputs[index + 1].focus(); return }
            submit()
        }, () => { if (!saved) cancel?.() })
        const submit = () => {
            const values = Object.fromEntries(inputs.map(input => [input.dataset.edit, input.value]))
            if (save(values) === false) return
            saved = true
            NB.closeOverlay()
        }
        el.addEventListener('click', event => {
            if (event.target.closest('[data-edit-save]')) submit()
            else if (event.target.closest('[data-edit-cancel]')) NB.closeOverlay()
        })
        const inputs = $$('[data-edit]', el)
        inputs.forEach((input, index) => { input.value = fields[index].value ?? ''; NB.fitText(input) })
        inputs[0].focus()
        inputs[0].setSelectionRange(inputs[0].value.length, inputs[0].value.length)
    }

    /** Name plus, for presets and characters, the prompt and UC pieces. A preset's name is written "폴더/이름". */
    NB.editItem = (kind, item) => {
        const pieces = kind === 'scene' ? [] : [{ key: 'prompt', label: '프롬프트', value: item.prompt, rows: 2 }, { key: 'uc', label: 'UC', value: item.uc, rows: 2 }]
        NB.editWindow({
            title: { preset: '프리셋', scene: '씬', character: '캐릭터' }[kind],
            fields: [{ key: 'name', label: kind === 'preset' ? '폴더/이름' : '이름', value: kind === 'preset' ? `${item.folder}/${item.name}` : item.name }, ...pieces],
            save: values => NB.store.updateItem(kind, item.id, values),
        })
    }
})(window.NB)
