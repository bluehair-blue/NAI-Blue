import { beforeEach, describe, expect, it } from 'vitest'
import { getNaiModelCapabilityEntry } from '@/domain/generation/model-capability-table'
import { V5_PRECISE_REFERENCE_RULES } from '@/domain/generation/precise-reference'
import { ACTION_BY_ID } from '@/domain/shortcuts/keymap'
import {
    LAUNCH_WIKI_GLOSSARY,
    LAUNCH_WIKI_PLAYBOOKS,
    searchLaunchWiki,
    type WikiBridgeAction,
} from '@/domain/workbench/launch-wiki'
import { useWorkbenchShellStore } from '@/stores/workbench-shell-store'

const shell = () => useWorkbenchShellStore.getState()
const initial = shell()

describe('Launch Center Wiki domain & boot contract', () => {
    beforeEach(() => useWorkbenchShellStore.setState(initial, true))

    it('boots with centerStageTab set to wiki regardless of stored dockMode and never persists centerStageTab', () => {
        expect(initial.centerStageTab).toBe('wiki')
        shell().setCenterStageTab('gallery')
        expect(shell().centerStageTab).toBe('gallery')
        shell().openWiki()
        expect(shell()).toMatchObject({ centerStageTab: 'wiki', historyOpen: false, mobileDockOpen: false })
        expect(shell().wikiFocusNonce).toBeGreaterThan(initial.wikiFocusNonce)
    })

    it('keeps wiki open when switching dock to single mode with keepCenterTab', () => {
        shell().openDock('multi')
        shell().openWiki()
        shell().setDockMode('single', { openMobile: true, keepCenterTab: true })
        expect(shell()).toMatchObject({ dockMode: 'single', centerStageTab: 'wiki', mobileDockOpen: true })
    })

    it('provides 6 purpose playbooks and 7 glossary items with zero hardcoded shortcut chords', () => {
        expect(LAUNCH_WIKI_PLAYBOOKS).toHaveLength(6)
        expect(LAUNCH_WIKI_GLOSSARY).toHaveLength(7)

        const hardcodedChord = /\b(?:Ctrl|Alt|Shift|Cmd)\s*\+|(?<![A-Za-z0-9])F(?:1|2|4)(?![A-Za-z0-9])/
        for (const playbook of LAUNCH_WIKI_PLAYBOOKS) {
            expect(playbook.steps.length).toBeGreaterThanOrEqual(4)
            for (const text of [playbook.title, playbook.shortTitle, playbook.subtitle, playbook.audience]) {
                expect(text).not.toMatch(hardcodedChord)
            }
            for (const step of playbook.steps) {
                for (const text of [step.title, step.summary, ...(step.details ?? []), step.tip ?? '']) {
                    expect(text).not.toMatch(hardcodedChord)
                }
                for (const actionId of step.shortcutActionIds ?? []) {
                    expect(ACTION_BY_ID[actionId]).toBeDefined()
                }
                for (const btn of step.actions ?? []) {
                    if (btn.shortcutActionId) expect(ACTION_BY_ID[btn.shortcutActionId]).toBeDefined()
                }
            }
        }
        for (const item of LAUNCH_WIKI_GLOSSARY) {
            expect(item.term).not.toMatch(hardcodedChord)
            expect(item.summary).not.toMatch(hardcodedChord)
            expect(item.detail).not.toMatch(hardcodedChord)
            if (item.shortcutActionId) expect(ACTION_BY_ID[item.shortcutActionId]).toBeDefined()
        }
    })

    it('stays aligned with V5/V4.5 model capability table and uses strictly non-destructive bridge actions', () => {
        const v5 = getNaiModelCapabilityEntry('nai-diffusion-5-full')
        const v45 = getNaiModelCapabilityEntry('nai-diffusion-4-5-full')
        expect(v5?.capabilities.maxCharacters).toBe(32)
        expect(v5?.capabilities.vibeTransfer).toBe(false)
        expect(v45?.capabilities.vibeTransfer).toBe(true)
        expect(V5_PRECISE_REFERENCE_RULES.strengthMax).toBe(5)

        const allowedKinds = new Set<WikiBridgeAction['kind']>([
            'dock-single-step',
            'dock-multi',
            'center-gallery',
            'open-history',
            'navigate',
        ])
        const allActions = LAUNCH_WIKI_PLAYBOOKS.flatMap(p => p.steps.flatMap(s => s.actions ?? []))
        expect(allActions.length).toBeGreaterThanOrEqual(6)
        for (const btn of allActions) {
            expect(allowedKinds.has(btn.action.kind)).toBe(true)
        }
    })

    it('filters playbooks and glossary across Korean/English keywords and synonyms', () => {
        const empty = searchLaunchWiki('   ')
        expect(empty.playbooks).toHaveLength(6)
        expect(empty.glossary).toHaveLength(7)
        expect(empty.tokens).toEqual([])

        for (const query of ['무료', 'anlas', '화풍', 'vibe', '시드', '인페인트', '표정', '폴더', '백업', '투명']) {
            const res = searchLaunchWiki(query)
            expect(res.playbooks.length + res.glossary.length, `query=${query}`).toBeGreaterThan(0)
            expect(res.tokens.length).toBeGreaterThan(0)
        }

        const none = searchLaunchWiki('zzzyyyxxx-no-match-999')
        expect(none.playbooks).toHaveLength(0)
        expect(none.glossary).toHaveLength(0)
    })
})
