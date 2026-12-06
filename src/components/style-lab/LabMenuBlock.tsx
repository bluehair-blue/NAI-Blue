import { useCallback, useRef } from 'react'
import { STYLE_LAB_STEPS, type StyleLabStepId } from '@/domain/style-lab/workbench-workflow'
import { ZoneHead, useFocusZone } from '@/components/workbench/PageFrame'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface LabMenuBlockProps {
    readonly step: StyleLabStepId
    readonly stepMeta: Readonly<Record<StyleLabStepId, string>>
    readonly onSelectStep: (step: StyleLabStepId) => void
}

export function LabMenuBlock({
    step,
    stepMeta,
    onSelectStep,
}: LabMenuBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)

    const focusMenu = useCallback(() => {
        bodyRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'lab-menu',
        title: '연구소',
        slot: 'left',
        page: 'stylelab',
        ref: blockRef,
        onFocus: focusMenu,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('lab-main', false)
            return true
        },
    })

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        const idx = Math.max(0, STYLE_LAB_STEPS.findIndex(s => s.id === step))
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = STYLE_LAB_STEPS[(idx + (event.key === 'ArrowDown' ? 1 : -1) + STYLE_LAB_STEPS.length) % STYLE_LAB_STEPS.length]
            onSelectStep(next.id)
            return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            workbenchFocusRegistry.goToZone('lab-main', false)
        }
    }

    const workflowSteps = STYLE_LAB_STEPS.filter(s => s.group === 'workflow')
    const inspectSteps = STYLE_LAB_STEPS.filter(s => s.group === 'inspect')

    return (
        <aside
            ref={blockRef}
            data-block="lab-menu"
            className="nb-lab-menu"
            aria-label="그림체 연구소 메뉴"
        >
            <header className="nb-lab-head">
                <ZoneHead title="연구소" zoneId="lab-menu" slot="left" />
            </header>
            <div
                ref={bodyRef}
                tabIndex={0}
                className="nb-lab-menu-body"
                onKeyDown={handleKeyDown}
            >
                <section className="nb-lab-group" aria-label="작업 순서">
                    <div className="nb-lab-group-title">작업 순서</div>
                    {workflowSteps.map(item => {
                        const current = item.id === step
                        return (
                            <button
                                key={item.id}
                                type="button"
                                tabIndex={-1}
                                data-lab-step={item.id}
                                data-current={current ? 'true' : undefined}
                                aria-current={current ? 'true' : undefined}
                                className="nb-lab-step-row"
                                onClick={() => onSelectStep(item.id)}
                                onDoubleClick={() => workbenchFocusRegistry.goToZone('lab-main', false)}
                            >
                                <i className="nb-lab-step-num">{item.number}</i>
                                <span className="nb-lab-step-label">{item.label}</span>
                                {stepMeta[item.id] && (
                                    <span className="nb-lab-step-meta">{stepMeta[item.id]}</span>
                                )}
                            </button>
                        )
                    })}
                </section>

                <section className="nb-lab-group" aria-label="살펴보기">
                    <div className="nb-lab-group-title">살펴보기</div>
                    {inspectSteps.map(item => {
                        const current = item.id === step
                        return (
                            <button
                                key={item.id}
                                type="button"
                                tabIndex={-1}
                                data-lab-step={item.id}
                                data-current={current ? 'true' : undefined}
                                aria-current={current ? 'true' : undefined}
                                className="nb-lab-step-row"
                                onClick={() => onSelectStep(item.id)}
                                onDoubleClick={() => workbenchFocusRegistry.goToZone('lab-main', false)}
                            >
                                <span className="nb-lab-step-label">{item.label}</span>
                                {stepMeta[item.id] && (
                                    <span className="nb-lab-step-meta">{stepMeta[item.id]}</span>
                                )}
                            </button>
                        )
                    })}
                </section>
            </div>
        </aside>
    )
}
