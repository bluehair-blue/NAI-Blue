import { agentAuthoringInputContracts, workspaceSnapshotInputContract, type AgentCommandInputContract } from './agent-authoring-input'
import type { JsonObject } from '@/domain/composition/types'
import { AgentCommandError, type AgentCommandName } from './agent-command-contract'
import { agentProductionInputContracts } from './agent-production-input'

export type { AgentCommandInputContract } from './agent-authoring-input'

const dialect = 'https://json-schema.org/draft/2020-12/schema'
const identifier = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$' }
const digest = { type: 'string', pattern: '^sha256:[a-f0-9]{64}$' }
const integer = (maximum: number, minimum = 0): JsonObject => ({ type: 'integer', minimum, maximum })
const object = (properties: JsonObject): JsonObject => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) {
        throw new AgentCommandError('INVALID_COMMAND_INPUT')
    }
    return value as Record<string, unknown>
}

/** Existing application validators remain admission authority; schema is transport metadata. */
function validatePlanInput(value: JsonObject): JsonObject {
    const sceneSource = !!value.source && typeof value.source === 'object' && !Array.isArray(value.source) && value.source.kind === 'scene'
    const input = record(value, sceneSource ? ['source', 'seedPolicy', 'budget'] : ['source', 'count', 'seedPolicy', 'budget'])
    const source = record(input.source, sceneSource ? ['kind', 'targets'] : ['kind', 'draftId', 'expectedRevision'])
    if (sceneSource) {
        if (!Array.isArray(source.targets) || !source.targets.length || source.targets.length > 100) throw new AgentCommandError('INVALID_COMMAND_INPUT')
        const identities = new Set<string>()
        let count = 0
        for (const item of source.targets) {
            const target = record(item, ['presetId', 'sceneId', 'expectedRevision', 'count'])
            if (['presetId', 'sceneId'].some(key => typeof target[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(target[key] as string))
                || !Number.isSafeInteger(target.expectedRevision) || Number(target.expectedRevision) < 0
                || !Number.isSafeInteger(target.count) || Number(target.count) < 1 || Number(target.count) > 100) throw new AgentCommandError('INVALID_COMMAND_INPUT')
            const identity = JSON.stringify([target.presetId, target.sceneId])
            if (identities.has(identity)) throw new AgentCommandError('INVALID_COMMAND_INPUT')
            identities.add(identity)
            count += Number(target.count)
        }
        if (count > 100) throw new AgentCommandError('INVALID_COMMAND_INPUT')
    }
    if (!sceneSource) {
    if (source.kind !== 'workflow-draft' || typeof source.draftId !== 'string'
        || source.draftId.trim() !== source.draftId || source.draftId.length === 0 || source.draftId.length > 200
        || !Number.isSafeInteger(source.expectedRevision) || Number(source.expectedRevision) < 0
        || !Number.isSafeInteger(input.count) || Number(input.count) < 1 || Number(input.count) > 100) {
        throw new AgentCommandError('INVALID_COMMAND_INPUT')
    }
    }
    if (typeof input.seedPolicy !== 'object' || input.seedPolicy === null || Array.isArray(input.seedPolicy)) {
        throw new AgentCommandError('INVALID_COMMAND_INPUT')
    }
    const seedKind = (input.seedPolicy as Record<string, unknown>).kind
    const seed = record(input.seedPolicy, seedKind === 'random' ? ['kind']
        : seedKind === 'fixed' ? ['kind', 'seed'] : ['kind', 'firstSeed'])
    if (!['random', 'fixed', 'increment'].includes(seed.kind as string)) throw new AgentCommandError('INVALID_COMMAND_INPUT')
    const seedValue = seed.kind === 'fixed' ? seed.seed : seed.firstSeed
    if (seed.kind !== 'random' && (!Number.isSafeInteger(seedValue) || Number(seedValue) < 0
        || Number(seedValue) > 0xffff_ffff)) throw new AgentCommandError('INVALID_COMMAND_INPUT')
    const budget = record(input.budget, ['maxImages', 'maxAnlas'])
    if (!Number.isSafeInteger(budget.maxImages) || Number(budget.maxImages) < 0 || Number(budget.maxImages) > 100
        || typeof budget.maxAnlas !== 'number' || !Number.isFinite(budget.maxAnlas) || budget.maxAnlas < 0) {
        throw new AgentCommandError('INVALID_COMMAND_INPUT')
    }
    return value
}

function referenceContract(properties: JsonObject, pattern: RegExp): AgentCommandInputContract {
    const keys = Object.keys(properties)
    return { schema: { $schema: dialect, ...object(properties) }, validate: input => {
        const value = record(input, keys)
        if (keys.some(key => typeof value[key] !== 'string' || !pattern.test(value[key] as string))) {
            throw new AgentCommandError('INVALID_COMMAND_INPUT')
        }
        return input
    } }
}

const empty: AgentCommandInputContract = { schema: { $schema: dialect, ...object({}) }, validate: input => {
    record(input, [])
    return input
} }
const run = referenceContract({ runId: identifier }, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/)
const selectedRun = referenceContract({ runId: identifier, jobId: identifier }, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/)
const runInspection: AgentCommandInputContract = {
    schema: { ...run.schema, properties: { runId: identifier, jobId: identifier } },
    validate: input => Object.prototype.hasOwnProperty.call(input, 'jobId')
        ? selectedRun.validate(input) : run.validate(input),
}
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/
const unit = { type: 'number', minimum: 0, maximum: 1 }
const extent = { type: 'number', exclusiveMinimum: 0, maximum: 1 }
// Float sums such as 0.7 + 0.3 can land a hair above 1; the renderer clamps to the image.
const REGION_EPSILON = 1e-9
/** Optional fields stay absent when unused, so the same request still validates on builds without them. */
const artifactImage: AgentCommandInputContract = {
    schema: { $schema: dialect, type: 'object', properties: { artifactId: identifier, maxSide: integer(1536, 64),
        region: { ...object({ x: unit, y: unit, width: extent, height: extent }),
            description: 'Normalized 0-1 rectangle of the original; width and height above 0, inside the image.' } },
    required: ['artifactId'], additionalProperties: false },
    validate: input => {
        const keys = Object.keys(input)
        if (keys.some(key => !['artifactId', 'maxSide', 'region'].includes(key))
            || typeof input.artifactId !== 'string' || !ID_PATTERN.test(input.artifactId)
            || (input.maxSide !== undefined && (!Number.isSafeInteger(input.maxSide) || Number(input.maxSide) < 64 || Number(input.maxSide) > 1536))) {
            throw new AgentCommandError('INVALID_COMMAND_INPUT')
        }
        if (input.region !== undefined) {
            const region = record(input.region, ['x', 'y', 'width', 'height'])
            const [x, y, width, height] = [region.x, region.y, region.width, region.height]
            if (![x, y, width, height].every(value => typeof value === 'number' && Number.isFinite(value))) throw new AgentCommandError('INVALID_COMMAND_INPUT')
            const [left, top, w, h] = [x, y, width, height] as number[]
            if (left < 0 || top < 0 || left >= 1 || top >= 1 || w <= 0 || h <= 0 || w > 1 || h > 1
                || left + w > 1 + REGION_EPSILON || top + h > 1 + REGION_EPSILON) {
                throw new AgentCommandError('INVALID_COMMAND_INPUT')
            }
        }
        return input
    },
}
/** One bare image file name inside the fixed import folder; no separator, traversal, drive or device name. */
export function isAgentImportFileName(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 255 && value.trim() === value
        && /^[^<>:"/\\|?*\u0000-\u001f\u007f]+\.(?:png|webp)$/.test(value) && !value.includes('..')
        // Windows also resolves a device name followed by spaces, and COM/LPT with superscript digits.
        && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*\./i.test(value)
}
const artifactImport: AgentCommandInputContract = {
    schema: { $schema: dialect, ...object({ fileName: { type: 'string', minLength: 5, maxLength: 255,
        pattern: '^(?!.*\\.\\.)[^<>:"/\\\\|?*\\u0000-\\u001f\\u007f]+\\.(?:png|webp)$' } }) },
    validate: input => {
        if (!isAgentImportFileName(record(input, ['fileName']).fileName)) throw new AgentCommandError('INVALID_COMMAND_INPUT')
        return input
    },
}
const artifactUpscale: AgentCommandInputContract = {
    schema: { $schema: dialect, ...object({ artifactId: identifier, contentChecksum: digest, maxAnlas: integer(100, 0) }) },
    validate: input => {
        const value = record(input, ['artifactId', 'contentChecksum', 'maxAnlas'])
        if (typeof value.artifactId !== 'string' || !ID_PATTERN.test(value.artifactId)
            || typeof value.contentChecksum !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.contentChecksum)
            || !Number.isSafeInteger(value.maxAnlas) || Number(value.maxAnlas) < 0 || Number(value.maxAnlas) > 100) {
            throw new AgentCommandError('INVALID_COMMAND_INPUT')
        }
        return input
    },
}
const contracts: Partial<Record<AgentCommandName, AgentCommandInputContract>> = {
    'system.describe_capabilities': empty,
    'workspace.get_snapshot': workspaceSnapshotInputContract,
    ...agentAuthoringInputContracts,
    ...agentProductionInputContracts,
    'generation.get_run': runInspection,
    'artifact.get_image': artifactImage,
    'artifact.import': artifactImport,
    'artifact.upscale': artifactUpscale,
    'generation.cancel': run,
    'generation.retry_storage': referenceContract({ jobId: identifier, runId: identifier }, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/),
    'generation.enqueue': referenceContract({ planId: digest, planHash: digest }, /^sha256:[a-f0-9]{64}$/),
    'generation.plan': {
        validate: validatePlanInput,
        schema: { $schema: dialect, oneOf: [object({
            source: object({ kind: { const: 'workflow-draft' },
                draftId: { type: 'string', minLength: 1, maxLength: 200, pattern: '^\\S(?:[\\s\\S]*\\S)?(?![\\s\\S])',
                    description: 'Existing workflow draft ID. Application additionally limits the ID to 200 UTF-16 code units.',
                    'x-maxUtf16Length': 200 },
                expectedRevision: integer(Number.MAX_SAFE_INTEGER) }),
            count: integer(100, 1),
            seedPolicy: { oneOf: [object({ kind: { const: 'random' } }),
                object({ kind: { const: 'fixed' }, seed: integer(0xffff_ffff) }),
                object({ kind: { const: 'increment' }, firstSeed: integer(0xffff_ffff) })] },
            budget: object({ maxImages: integer(100), maxAnlas: { type: 'number', minimum: 0, maximum: Number.MAX_VALUE } }),
        }), object({
            source: object({ kind: { const: 'scene' }, targets: { type: 'array', minItems: 1, maxItems: 100,
                items: object({ presetId: identifier, sceneId: identifier, expectedRevision: integer(Number.MAX_SAFE_INTEGER), count: integer(100, 1) }),
                description: 'Unique preset/Scene targets; total image count across targets must not exceed 100.' } }),
            seedPolicy: { oneOf: [object({ kind: { const: 'random' } }),
                object({ kind: { const: 'fixed' }, seed: integer(0xffff_ffff) }),
                object({ kind: { const: 'increment' }, firstSeed: integer(0xffff_ffff) })] },
            budget: object({ maxImages: integer(100), maxAnlas: { type: 'number', minimum: 0, maximum: Number.MAX_VALUE } }),
        })] },
    },
}

/** Only implemented input contracts exist here; runtime registration still decides availability. */
export function getAgentCommandInputContract(name: AgentCommandName): AgentCommandInputContract | undefined {
    const contract = contracts[name]
    return contract && { validate: contract.validate, schema: structuredClone(contract.schema) }
}
