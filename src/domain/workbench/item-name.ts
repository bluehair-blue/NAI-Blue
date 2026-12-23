/** What a preset or character without a name is called on screen. The stored name stays empty. */
export const UNTITLED_ITEM_NAME = '(이름 없음)'

export function displayItemName(name: string): string {
    return name.trim() || UNTITLED_ITEM_NAME
}

/** Runs when a name field loses focus: while typing, every space is kept as the user wrote it. */
export function commitTrimmedName(name: string, commit: (trimmed: string) => void): void {
    const trimmed = name.trim()
    if (trimmed !== name) commit(trimmed)
}
