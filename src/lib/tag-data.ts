import {
    applyNovelAiTagRenamesPure,
    NAI_RENAMED_TAGS,
    type RawTagEntry,
} from '@/domain/autocomplete/tag-index'

export { NAI_RENAMED_TAGS }

export interface Tag {
    label: string
    value: string
    count: number
    type: string
    searchAliases?: string[]
}

export interface IndexedTag extends Tag {
    _lower: string
    _searchTerms: string[]
}

interface AutocompleteTagIndex {
    all: IndexedTag[]
    byFirstChar: Record<string, IndexedTag[]>
}

let tagsPromise: Promise<Tag[]> | null = null
let autocompleteIndexPromise: Promise<AutocompleteTagIndex> | null = null

/** Canonicalize NovelAI-incompatible Danbooru names without mutating tag data. */
export function applyNovelAiTagRenames(tags: readonly Tag[]): Tag[] {
    return applyNovelAiTagRenamesPure(tags as readonly RawTagEntry[]).map(entry => ({
        label: entry.label,
        value: entry.value,
        count: entry.count,
        type: entry.type,
        ...(entry.searchAliases ? { searchAliases: [...entry.searchAliases] } : {}),
    }))
}

function resolvePublicTagsUrl(): string {
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
        return new URL('/tags/tags.json', window.location.origin).toString()
    }
    return '/tags/tags.json'
}

/**
 * Loads the replaceable `/tags/tags.json` asset lazily (never bundled into the JS
 * startup chunk). Prefer `tagAutocompleteService` (Web Worker) for UI search.
 */
export function loadTags(): Promise<Tag[]> {
    if (!tagsPromise) {
        tagsPromise = fetch(resolvePublicTagsUrl())
            .then(async response => {
                if (!response.ok) throw new Error(`Failed to fetch tags.json (${response.status})`)
                return applyNovelAiTagRenames((await response.json()) as Tag[])
            })
            .catch(error => {
                tagsPromise = null
                throw error
            })
    }

    return tagsPromise
}

export function loadAutocompleteTagIndex(): Promise<AutocompleteTagIndex> {
    if (!autocompleteIndexPromise) {
        autocompleteIndexPromise = loadTags().then(tags => {
            const all = tags.map(tag => ({
                ...tag,
                _lower: tag.label.toLowerCase(),
                _searchTerms: [tag.label, ...(tag.searchAliases ?? [])]
                    .map(term => term.toLowerCase()),
            }))

            const byFirstChar: Record<string, IndexedTag[]> = {}
            for (const tag of all) {
                for (const firstChar of new Set(tag._searchTerms.map(term => term[0] || '_'))) {
                    if (!byFirstChar[firstChar]) byFirstChar[firstChar] = []
                    byFirstChar[firstChar].push(tag)
                }
            }

            return { all, byFirstChar }
        })
    }

    return autocompleteIndexPromise
}
