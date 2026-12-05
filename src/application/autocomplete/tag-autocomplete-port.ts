/**
 * Application port for tag autocomplete (local off-thread index + optional remote suggest-tags).
 *
 * Dependencies: domain/autocomplete/tag-index.ts only.
 * Decouples UI editors (`PromptSyntaxTextarea`, `AutocompleteTextarea`) from stores and transports.
 */

import type { TagSearchMatch } from '@/domain/autocomplete/tag-index'

export type TagSuggestion = TagSearchMatch

export interface RemoteTagSearchOptions {
    readonly model: string
    readonly signal?: AbortSignal
}

export interface TagAutocompletePort {
    /** Optional warm-up hint when an editor mounts or receives focus (never called at app startup). */
    preload?(): void
    /** Fast local search off the main thread. */
    searchLocal(query: string, limit?: number): Promise<readonly TagSuggestion[]>
    /** Optional remote NovelAI suggest-tags lookup; returns [] when disabled or offline. */
    searchRemote?(query: string, options: RemoteTagSearchOptions): Promise<readonly TagSuggestion[]>
    /** Whether remote suggestions are currently enabled by user settings. */
    isRemoteEnabled?(): boolean
    /** Optional inline toggle for remote suggestions. */
    setRemoteEnabled?(enabled: boolean): void
}
