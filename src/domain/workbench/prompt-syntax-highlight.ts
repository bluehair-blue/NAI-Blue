/**
 * Pure domain syntax highlighter tokenizer for NovelAI prompts.
 *
 * Dependencies: none.
 * Guarantee: concatenating all returned spans' `text` always equals the input
 * string character-for-character so a backdrop mirror aligns 1:1 with `<textarea>`.
 */

export type PromptSyntaxKind =
    | 'plain'
    | 'comment'
    | 'heading'
    | 'randomizer'
    | 'weight-up'
    | 'weight-down'
    | 'weight-neutral'
    | 'delim'

export interface TokenizePromptSyntaxOptions {
    /** When true (V5 models), lines starting with `#` are Markdown headings rather than comments. */
    readonly preserveMarkdownHeadings?: boolean
}

export interface PromptSyntaxSpan {
    readonly kind: PromptSyntaxKind
    readonly text: string
}

function pushSpan(out: PromptSyntaxSpan[], kind: PromptSyntaxKind, text: string): void {
    if (!text) return
    const prev = out[out.length - 1]
    if (prev && prev.kind === kind) {
        out[out.length - 1] = { kind, text: prev.text + text }
    } else {
        out.push({ kind, text })
    }
}

const NUMERIC_WEIGHT_RE = /^(-?\d+(?:\.\d+)?)(::)/

function tokenizeLine(
    line: string,
    out: PromptSyntaxSpan[],
    preserveMarkdownHeadings: boolean,
): void {
    if (line.trimStart().startsWith('#')) {
        pushSpan(out, preserveMarkdownHeadings ? 'heading' : 'comment', line)
        return
    }

    const len = line.length
    let i = 0
    const weightStack: Array<'weight-up' | 'weight-down' | 'weight-neutral'> = []

    const activeWeight = (): PromptSyntaxKind => (
        weightStack.length > 0 ? weightStack[weightStack.length - 1] : 'plain'
    )

    while (i < len) {
        // 1. Randomizer block: ||a|b|c||
        if (line[i] === '|' && line[i + 1] === '|') {
            const closeIdx = line.indexOf('||', i + 2)
            if (closeIdx !== -1) {
                pushSpan(out, 'delim', '||')
                pushSpan(out, 'randomizer', line.slice(i + 2, closeIdx))
                pushSpan(out, 'delim', '||')
                i = closeIdx + 2
                continue
            }
            pushSpan(out, 'delim', '||')
            i += 2
            continue
        }

        // 2. Numeric weight opener: e.g. 1.2::, 0.5::, -0.8::, 1::
        const rest = line.slice(i)
        const numMatch = NUMERIC_WEIGHT_RE.exec(rest)
        if (numMatch) {
            const numVal = Number(numMatch[1])
            const kind: 'weight-up' | 'weight-down' | 'weight-neutral' =
                numVal > 1 ? 'weight-up' : numVal < 1 ? 'weight-down' : 'weight-neutral'
            pushSpan(out, 'delim', numMatch[0])
            weightStack.push(kind)
            i += numMatch[0].length
            continue
        }

        // 3. Numeric weight closer: ::
        if (line[i] === ':' && line[i + 1] === ':') {
            pushSpan(out, 'delim', '::')
            if (weightStack.length > 0) weightStack.pop()
            i += 2
            continue
        }

        // 4. Brace emphasis { ... }
        if (line[i] === '{') {
            pushSpan(out, 'delim', '{')
            weightStack.push('weight-up')
            i += 1
            continue
        }
        if (line[i] === '}') {
            pushSpan(out, 'delim', '}')
            if (weightStack.length > 0) weightStack.pop()
            i += 1
            continue
        }

        // 5. Bracket de-emphasis [ ... ]
        if (line[i] === '[') {
            pushSpan(out, 'delim', '[')
            weightStack.push('weight-down')
            i += 1
            continue
        }
        if (line[i] === ']') {
            pushSpan(out, 'delim', ']')
            if (weightStack.length > 0) weightStack.pop()
            i += 1
            continue
        }

        // 6. Regular character run up to next special delimiter
        let next = i + 1
        while (next < len) {
            const ch = line[next]
            if (
                ch === '{'
                || ch === '}'
                || ch === '['
                || ch === ']'
                || (ch === '|' && line[next + 1] === '|')
                || (ch === ':' && line[next + 1] === ':')
                || ((ch === '-' || (ch >= '0' && ch <= '9')) && NUMERIC_WEIGHT_RE.test(line.slice(next)))
            ) {
                break
            }
            next += 1
        }
        pushSpan(out, activeWeight(), line.slice(i, next))
        i = next
    }
}

/** Tokenizes a full multi-line prompt string into lossless syntax highlight spans. */
export function tokenizePromptSyntax(
    text: string,
    options?: TokenizePromptSyntaxOptions,
): PromptSyntaxSpan[] {
    if (!text) return []
    const preserveMarkdownHeadings = options?.preserveMarkdownHeadings === true
    const out: PromptSyntaxSpan[] = []
    const lines = text.split('\n')
    for (let idx = 0; idx < lines.length; idx += 1) {
        if (idx > 0) pushSpan(out, 'plain', '\n')
        tokenizeLine(lines[idx], out, preserveMarkdownHeadings)
    }
    return out
}
