import { useEffect, useRef, useState } from 'react'
import type {
    ProductionCharacterRefMode,
    ProductionDelayMode,
    ProductionFillMode,
    ProductionOrderMode,
    ProductionRules,
    ProductionSubfolderMode,
} from '@/domain/production/types'
import { SwitchControl } from '@/components/workbench/SwitchControl'

function NumericRuleInput({
    value,
    min,
    max,
    ariaLabel,
    onCommit,
}: {
    readonly value: number
    readonly min: number
    readonly max: number
    readonly ariaLabel: string
    readonly onCommit: (next: number) => void
}) {
    const [draft, setDraft] = useState(String(value))
    const focusedRef = useRef(false)

    useEffect(() => {
        if (!focusedRef.current) setDraft(String(value))
    }, [value])

    const commit = (raw: string) => {
        const parsed = Number.parseInt(raw.trim(), 10)
        const clamped = Number.isFinite(parsed)
            ? Math.max(min, Math.min(max, parsed))
            : value
        setDraft(String(clamped))
        if (clamped !== value) onCommit(clamped)
    }

    return (
        <input
            type="text"
            inputMode="numeric"
            spellCheck={false}
            className="nb-prod-num"
            aria-label={ariaLabel}
            value={draft}
            onFocus={() => { focusedRef.current = true }}
            onChange={(e) => {
                const raw = e.target.value
                setDraft(raw)
                const parsed = Number.parseInt(raw.trim(), 10)
                if (Number.isFinite(parsed) && parsed >= min && parsed <= max && parsed !== value) {
                    onCommit(parsed)
                }
            }}
            onBlur={() => {
                focusedRef.current = false
                commit(draft)
            }}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    e.preventDefault()
                    commit(draft)
                }
            }}
        />
    )
}

export function formatRuleSummary(rules: ProductionRules): string {
    const order = rules.order === 'character' ? '캐릭터별' : '씬별'
    const delay = rules.delayMode === 'fixed'
        ? `${rules.delayFixedSec}초씩 대기`
        : rules.delayMode === 'random'
            ? `${rules.delayRandomMinSec}~${rules.delayRandomMaxSec}초 대기`
            : '대기 없음'
    const sub = rules.subfolderMode === 'character' ? '씬 › 캐릭터' : '씬'
    const fill = rules.fillMode === 'fill' ? '빼고 채우기' : '그대로 더하기'
    const charRef = rules.characterRefMode === 'off' ? '레퍼런스 끄기' : '캐릭터 설정 그대로'
    return `기본 ${rules.defaultCount.toLocaleString('ko-KR')}장 · ${order} · ${delay} · 재시도 ${rules.retryPerJob}회 · 연속 ${rules.pauseOnErrorStreak}회 멈춤 · 저장 폴더 ${sub} · ${fill} · ${charRef}`
}

export interface ProductionRulesFormProps {
    readonly rules: ProductionRules
    readonly onChange: (patch: Partial<ProductionRules>) => void
}

export function ProductionRulesForm({ rules, onChange }: ProductionRulesFormProps) {
    return (
        <div className="nb-prod-rules" role="region" aria-label="생산 실행 규칙">
            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">기본 장수</span>
                <NumericRuleInput
                    min={1}
                    max={10000}
                    ariaLabel="기본 장수"
                    value={rules.defaultCount}
                    onCommit={defaultCount => onChange({ defaultCount })}
                />
                <span>장 · 캐릭터를 켤 때 넣는 장수</span>
            </div>

            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">실행 순서</span>
                <SwitchControl<ProductionOrderMode>
                    ariaLabel="실행 순서"
                    value={rules.order}
                    onChange={order => onChange({ order })}
                    options={[
                        { value: 'character', label: '캐릭터별' },
                        { value: 'scene', label: '씬별' },
                    ]}
                />
            </div>

            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">이미지 간 대기</span>
                <SwitchControl<ProductionDelayMode>
                    ariaLabel="이미지 간 대기"
                    value={rules.delayMode}
                    onChange={delayMode => onChange({ delayMode })}
                    options={[
                        { value: 'none', label: '없음' },
                        { value: 'fixed', label: '고정' },
                        { value: 'random', label: '랜덤' },
                    ]}
                />
                {rules.delayMode === 'fixed' && (
                    <span className="inline-flex items-center gap-1.5">
                        <NumericRuleInput
                            min={0}
                            max={300}
                            ariaLabel="고정 대기 초"
                            value={rules.delayFixedSec}
                            onCommit={delayFixedSec => onChange({ delayFixedSec })}
                        />
                        <span>초</span>
                    </span>
                )}
                {rules.delayMode === 'random' && (
                    <span className="inline-flex items-center gap-1.5">
                        <NumericRuleInput
                            min={0}
                            max={300}
                            ariaLabel="최소 대기 초"
                            value={rules.delayRandomMinSec}
                            onCommit={delayRandomMinSec => onChange({ delayRandomMinSec })}
                        />
                        <span>~</span>
                        <NumericRuleInput
                            min={0}
                            max={300}
                            ariaLabel="최대 대기 초"
                            value={rules.delayRandomMaxSec}
                            onCommit={delayRandomMaxSec => onChange({ delayRandomMaxSec })}
                        />
                        <span>초</span>
                    </span>
                )}
            </div>

            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">오류 처리</span>
                <span className="inline-flex items-center gap-1.5">
                    <span>작업마다</span>
                    <NumericRuleInput
                        min={0}
                        max={10}
                        ariaLabel="작업당 재시도 횟수"
                        value={rules.retryPerJob}
                        onCommit={retryPerJob => onChange({ retryPerJob })}
                    />
                    <span>회 재시도</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                    <span>오류가 연속</span>
                    <NumericRuleInput
                        min={1}
                        max={50}
                        ariaLabel="연속 오류 일시정지 횟수"
                        value={rules.pauseOnErrorStreak}
                        onCommit={pauseOnErrorStreak => onChange({ pauseOnErrorStreak })}
                    />
                    <span>회면 일시정지</span>
                </span>
            </div>

            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">씬 폴더 안에서</span>
                <SwitchControl<ProductionSubfolderMode>
                    ariaLabel="씬 폴더 안 나누기"
                    // Every Scene has its own folder now, so the older per-Scene choice means no extra level.
                    value={rules.subfolderMode === 'character' ? 'character' : 'none'}
                    onChange={subfolderMode => onChange({ subfolderMode })}
                    options={[
                        { value: 'none', label: '한곳에 저장' },
                        { value: 'character', label: '캐릭터별 폴더' },
                    ]}
                />
            </div>

            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">이미 있는 장수</span>
                <SwitchControl<ProductionFillMode>
                    ariaLabel="이미 있는 장수 처리"
                    value={rules.fillMode}
                    onChange={fillMode => onChange({ fillMode })}
                    options={[
                        { value: 'add', label: '그대로 더하기' },
                        { value: 'fill', label: '빼고 채우기' },
                    ]}
                />
                <span className="text-xs text-muted-foreground">
                    {rules.fillMode === 'fill'
                        ? '대상 폴더의 정상·미제외 기존 장수를 빼고 부족분만 생성해요'
                        : '기존 파일과 무관하게 목표 장수만큼 생성해요'}
                </span>
            </div>

            <div className="nb-prod-rule-row">
                <span className="nb-prod-rule-key">캐릭터 레퍼런스</span>
                <SwitchControl<ProductionCharacterRefMode>
                    ariaLabel="생산 전체 캐릭터 레퍼런스"
                    value={rules.characterRefMode}
                    onChange={characterRefMode => onChange({ characterRefMode })}
                    options={[
                        { value: 'character', label: '캐릭터 설정 그대로' },
                        { value: 'off', label: '모두 끄기' },
                    ]}
                />
                <span className="text-xs text-muted-foreground">
                    {rules.characterRefMode === 'off'
                        ? '캐릭터 원본은 그대로 두고 이번 생산에서만 Precise Reference를 꺼요'
                        : '각 캐릭터에 켜 둔 Precise Reference 설정을 그대로 써요'}
                </span>
            </div>
        </div>
    )
}
