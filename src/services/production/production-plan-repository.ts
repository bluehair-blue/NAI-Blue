/**
 * Storage adapters for persisting `ProductionPlanDocument` (IndexedDB in real mode,
 * isolated in-memory storage in mock mode and unit tests).
 *
 * Dependencies: domain/production/types.ts, lib/indexed-db.ts.
 */

import {
    createDefaultProductionRules,
    type ProductionPlanDocument,
} from '@/domain/production/types'
import { indexedDBStorage } from '@/lib/indexed-db'

export const PRODUCTION_PLAN_STORAGE_KEY = 'nai-blue-production-plan-v1'

export interface ProductionPlanStoragePort {
    load(): Promise<ProductionPlanDocument | null>
    save(doc: ProductionPlanDocument): Promise<void>
}

function normalizeLoadedPlan(value: unknown): ProductionPlanDocument | null {
    if (!value || typeof value !== 'object') return null
    const record = value as Record<string, unknown>
    if (record.schemaVersion !== 1 || typeof record.runId !== 'string' || !Array.isArray(record.jobs)) {
        return null
    }
    const rawRules = record.rules && typeof record.rules === 'object'
        ? (record.rules as Record<string, unknown>)
        : {}
    return {
        schemaVersion: 1,
        runId: record.runId,
        jobs: record.jobs as ProductionPlanDocument['jobs'],
        rules: { ...createDefaultProductionRules(), ...rawRules },
        pairSequences: (record.pairSequences && typeof record.pairSequences === 'object'
            ? record.pairSequences
            : {}) as ProductionPlanDocument['pairSequences'],
        inFlight: (record.inFlight && typeof record.inFlight === 'object'
            ? record.inFlight
            : null) as ProductionPlanDocument['inFlight'],
        consent: (record.consent && typeof record.consent === 'object'
            ? record.consent
            : null) as ProductionPlanDocument['consent'],
        errorStreak: typeof record.errorStreak === 'number' ? record.errorStreak : 0,
        baselineExistingByPair: (record.baselineExistingByPair && typeof record.baselineExistingByPair === 'object'
            ? record.baselineExistingByPair
            : {}) as ProductionPlanDocument['baselineExistingByPair'],
        recentShots: Array.isArray(record.recentShots) ? (record.recentShots as ProductionPlanDocument['recentShots']) : [],
        excludedShotIds: Array.isArray(record.excludedShotIds) ? (record.excludedShotIds as readonly string[]) : [],
        clearedPairKeys: Array.isArray(record.clearedPairKeys) ? (record.clearedPairKeys as readonly string[]) : [],
        freshBySceneId: (record.freshBySceneId && typeof record.freshBySceneId === 'object'
            ? record.freshBySceneId
            : {}) as ProductionPlanDocument['freshBySceneId'],
        updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date().toISOString(),
    }
}

export class IndexedDbProductionPlanStorage implements ProductionPlanStoragePort {
    constructor(private readonly key = PRODUCTION_PLAN_STORAGE_KEY) {}

    async load(): Promise<ProductionPlanDocument | null> {
        const raw = await indexedDBStorage.getItem(this.key)
        if (raw === null) return null
        const parsed = JSON.parse(raw) as unknown
        return normalizeLoadedPlan(parsed)
    }

    async save(doc: ProductionPlanDocument): Promise<void> {
        await indexedDBStorage.setItem(this.key, JSON.stringify(doc))
    }
}

export class MemoryProductionPlanStorage implements ProductionPlanStoragePort {
    private doc: ProductionPlanDocument | null = null

    constructor(initial: ProductionPlanDocument | null = null) {
        this.doc = initial ? structuredClone(initial) : null
    }

    async load(): Promise<ProductionPlanDocument | null> {
        return this.doc ? structuredClone(this.doc) : null
    }

    async save(doc: ProductionPlanDocument): Promise<void> {
        this.doc = structuredClone(doc)
    }

    peek(): ProductionPlanDocument | null {
        return this.doc ? structuredClone(this.doc) : null
    }
}
