import { useCallback, useEffect, useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import type { SmartToolTrailStep } from '@/domain/smart-tools/types'
import { ZoneHead, useFocusZone, useWorkbenchAction } from '@/components/workbench/PageFrame'
import { workbenchFocusRegistry } from '@/lib/workbench/focus-registry'

export interface ToolTrailBlockProps {
    readonly trail: readonly SmartToolTrailStep[]
    readonly activeStepIndex: number
    readonly onSelectStep: (index: number) => void
    readonly onDeleteActiveStep: () => void
}

export function ToolTrailBlock({
    trail,
    activeStepIndex,
    onSelectStep,
    onDeleteActiveStep,
}: ToolTrailBlockProps) {
    const blockRef = useRef<HTMLElement | null>(null)
    const itemsRef = useRef<HTMLDivElement | null>(null)

    const focusTrail = useCallback(() => {
        blockRef.current?.focus()
    }, [])

    useFocusZone({
        id: 'tool-trail',
        title: '거쳐 온 길',
        slot: 'bottom',
        page: 'tools',
        ref: blockRef,
        onFocus: focusTrail,
        canLeave: () => true,
        onLeave: () => {
            workbenchFocusRegistry.goToZone('tool-stage', false)
            return true
        },
    })

    useWorkbenchAction({
        actionId: 'tools.deleteStep',
        blockId: 'tool-trail',
        page: 'tools',
        when: () => activeStepIndex > 0 && !workbenchFocusRegistry.hasOpenOverlay(),
        run: () => {
            onDeleteActiveStep()
            return true
        },
    })

    useEffect(() => {
        itemsRef.current
            ?.querySelector<HTMLElement>('[data-current="true"]')
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, [activeStepIndex, trail.length])

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (workbenchFocusRegistry.hasOpenOverlay()) return
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            onSelectStep(activeStepIndex + (event.key === 'ArrowRight' ? 1 : -1))
            return
        }
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            workbenchFocusRegistry.goToZone('tool-stage', false)
        }
    }

    return (
        <section
            ref={blockRef}
            tabIndex={0}
            data-block="tool-trail"
            className="nb-tool-trail"
            aria-label="거쳐 온 길"
            onKeyDown={handleKeyDown}
        >
            <ZoneHead title="거쳐 온 길" zoneId="tool-trail" slot="bottom" />

            {trail.length > 0 ? (
                <>
                    <div ref={itemsRef} className="nb-tool-trail-items">
                        {trail.map((step, index) => {
                            const isCurrent = index === activeStepIndex
                            const branched = step.fromIndex !== Math.max(0, index - 1)
                            const parentLabel = trail[step.fromIndex]?.label ?? '원본'
                            const variantCount = step.variants?.length ?? 0
                            return (
                                <div key={step.id} className="inline-flex items-center gap-2">
                                    {index > 0 && (
                                        <ChevronRight className="nb-tool-trail-sep h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                    <button
                                        type="button"
                                        tabIndex={-1}
                                        className="nb-tool-trail-step"
                                        data-current={isCurrent ? 'true' : undefined}
                                        aria-current={isCurrent ? 'step' : undefined}
                                        onClick={() => onSelectStep(index)}
                                    >
                                        <img src={step.src} alt="" loading="lazy" />
                                        <span className="nb-tool-trail-step-meta">
                                            <span>{step.label}</span>
                                            {branched && <small>{parentLabel}에서</small>}
                                            {variantCount > 1 && <small>{variantCount}종 저장</small>}
                                        </span>
                                    </button>
                                </div>
                            )
                        })}
                    </div>
                    <span className="nb-tool-trail-note">자동 저장 · 도구 폴더</span>
                </>
            ) : (
                <p className="nb-tool-trail-empty">이미지를 열면 거쳐 온 단계가 여기에 놓여요</p>
            )}
        </section>
    )
}
