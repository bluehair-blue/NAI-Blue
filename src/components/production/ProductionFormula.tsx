import { getJobRemainingCount } from '@/domain/production/operations'
import type { ProductionSchedulerSnapshot } from '@/services/production/production-scheduler'

export function formatDurationKorean(ms: number): string {
    const totalSec = Math.max(0, Math.round(ms / 1000))
    if (totalSec < 60) return `약 ${totalSec}초`
    const min = Math.floor(totalSec / 60)
    const sec = totalSec % 60
    if (min < 60) return sec > 0 ? `약 ${min}분 ${sec}초` : `약 ${min}분`
    const hr = Math.floor(min / 60)
    const remMin = min % 60
    return remMin > 0 ? `약 ${hr}시간 ${remMin}분` : `약 ${hr}시간`
}

export interface ProductionFormulaProps {
    readonly snapshot: ProductionSchedulerSnapshot
    /** `plan` spells out what will be made and what it costs; `run` counts what is already made. */
    readonly view: 'plan' | 'run'
}

/** One line that says how many images come out of the picked Scenes and characters, their cost and time. */
export function ProductionFormula({ snapshot, view }: ProductionFormulaProps) {
    const { plan, stats } = snapshot
    const errors = stats.errors > 0 && (
        <> · <em>오류 {stats.errors.toLocaleString('ko-KR')}건</em></>
    )

    if (view === 'run') {
        if (plan.jobs.length === 0) return <>진행할 작업이 없어요</>
        return (
            <>
                <b className="nb-prod-total">{stats.done.toLocaleString('ko-KR')}</b>
                {' / '}
                {stats.total.toLocaleString('ko-KR')}장
                <span className="nb-prod-meta">남은 {formatDurationKorean(stats.leftMs)}</span>
                {errors}
            </>
        )
    }

    const remainingOf = (job: typeof plan.jobs[number]) => getJobRemainingCount(job, plan.rules, plan.baselineExistingByPair)
    const unfinished = plan.jobs.filter(job => job.state !== 'error' && remainingOf(job) > 0)
    if (unfinished.length === 0) return <>고른 조합이 없어요 · 씬을 고르고 캐릭터를 켜세요{errors}</>

    const sceneCount = new Set(unfinished.map(job => job.sceneId)).size
    const characterIds = new Set(unfinished.map(job => job.characterId))
    const each = remainingOf(unfinished[0])
    const uniform = unfinished.length === sceneCount * characterIds.size
        && unfinished.every(job => job.done === 0 && remainingOf(job) === each)
    const who = characterIds.has(null)
        ? (characterIds.size > 1 ? <>（씬 그대로 + 캐릭터 <b>{characterIds.size - 1}</b>）</> : <>씬 그대로</>)
        : <>캐릭터 <b>{characterIds.size}</b></>

    return (
        <>
            {uniform
                ? <>씬 <b>{sceneCount}</b> × {who} × <b>{each.toLocaleString('ko-KR')}</b>장 = </>
                : <>씬 <b>{sceneCount}</b> · 조합 <b>{unfinished.length.toLocaleString('ko-KR')}</b>건 · 합계 </>}
            <b className="nb-prod-total">{stats.left.toLocaleString('ko-KR')}장</b>
            <span className="nb-prod-meta">
                예상 {stats.totalCostAnlas.toLocaleString('ko-KR')} Anlas · {formatDurationKorean(stats.leftMs)}
            </span>
            {errors}
        </>
    )
}
