/** The containers that scroll a prompt; the textarea inside always keeps its full height so its highlight mirror stays aligned. */
export const PROMPT_SCROLLER_SELECTOR = '.nb-fp-box, .nb-lib-syntax-scroll'

export interface PromptKeyLike {
    readonly key: string
    readonly ctrlKey: boolean
    readonly metaKey: boolean
    readonly altKey: boolean
    readonly isComposing?: boolean
    readonly keyCode?: number
}

/** True for keys that change the text. Moving, selecting, copying and shortcuts are not a wish to edit. */
export function isPromptEditIntentKey(event: PromptKeyLike): boolean {
    if (event.isComposing || event.keyCode === 229) return false
    if (event.ctrlKey || event.metaKey || event.altKey) return false
    return event.key.length === 1 || event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Delete'
}
