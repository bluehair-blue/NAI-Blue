#!/usr/bin/env node
/**
 * Verifies NovelAI transport audit logs (Phase 0 Section 5 / Phase 1):
 * 1. Zero overlapping [start.monoMs, end.monoMs] intervals within the same (layer, pid).
 * 2. Zero unclosed `start` records (crash / abnormal leak detection).
 * 3. Every Rust requestId matches a JS audit record with gateTicketId != null (no gate bypass).
 *
 * Usage:
 *   node scripts/qa/check-audit-overlap.mjs --dir <audit-dir> [--allow-empty]
 */
import fs from 'node:fs'
import path from 'node:path'

function parseArgs(argv) {
    let dir = null
    let allowEmpty = false
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i]
        if (arg === '--dir' && argv[i + 1]) {
            dir = argv[++i]
        } else if (arg === '--allow-empty') {
            allowEmpty = true
        }
    }
    return { dir, allowEmpty }
}

export function analyzeAuditRecords(records) {
    const byLayerPid = new Map()
    const jsByRequestId = new Map()
    const rustByRequestId = new Map()
    const malformed = []

    for (let index = 0; index < records.length; index += 1) {
        const record = records[index]
        if (
            !record
            || typeof record !== 'object'
            || (record.event !== 'start' && record.event !== 'end')
            || (record.layer !== 'js' && record.layer !== 'rust')
            || typeof record.requestId !== 'string'
            || typeof record.monoMs !== 'number'
            || !Number.isFinite(record.monoMs)
        ) {
            malformed.push({ index, record })
            continue
        }
        const key = `${record.layer}:${record.pid ?? 0}`
        if (!byLayerPid.has(key)) byLayerPid.set(key, [])
        byLayerPid.get(key).push(record)

        const targetMap = record.layer === 'js' ? jsByRequestId : rustByRequestId
        if (!targetMap.has(record.requestId)) targetMap.set(record.requestId, [])
        targetMap.get(record.requestId).push(record)
    }

    const overlaps = []
    const unclosed = []
    const unmatchedEnds = []

    for (const [scope, group] of byLayerPid.entries()) {
        const sorted = [...group].sort((a, b) => (a.monoMs - b.monoMs) || ((a.seq ?? 0) - (b.seq ?? 0)))
        const openByRequest = new Map()
        const intervals = []

        for (const rec of sorted) {
            if (rec.event === 'start') {
                openByRequest.set(rec.requestId, rec)
            } else {
                const startRec = openByRequest.get(rec.requestId)
                if (!startRec) {
                    unmatchedEnds.push({ scope, requestId: rec.requestId, monoMs: rec.monoMs })
                    continue
                }
                openByRequest.delete(rec.requestId)
                intervals.push({
                    scope,
                    requestId: rec.requestId,
                    startMono: startRec.monoMs,
                    endMono: rec.monoMs,
                    startSeq: startRec.seq ?? 0,
                    endSeq: rec.seq ?? 0,
                    kind: rec.kind,
                    gateTicketId: startRec.gateTicketId ?? rec.gateTicketId ?? null,
                })
            }
        }

        for (const [requestId, startRec] of openByRequest.entries()) {
            unclosed.push({ scope, requestId, startMono: startRec.monoMs, kind: startRec.kind })
        }

        // Sweep-line overlap detection: strict overlap where a second request starts
        // before the first request ends (or at the same monoMs with earlier endSeq > startSeq).
        intervals.sort((a, b) => (a.startMono - b.startMono) || (a.startSeq - b.startSeq))
        const active = []
        for (const current of intervals) {
            for (let i = active.length - 1; i >= 0; i -= 1) {
                const prev = active[i]
                const finishedBefore = prev.endMono < current.startMono
                    || (prev.endMono === current.startMono && prev.endSeq < current.startSeq)
                if (finishedBefore) {
                    active.splice(i, 1)
                } else {
                    overlaps.push({
                        scope,
                        first: { requestId: prev.requestId, startMono: prev.startMono, endMono: prev.endMono },
                        second: { requestId: current.requestId, startMono: current.startMono, endMono: current.endMono },
                    })
                }
            }
            active.push(current)
        }
    }

    const gateBypasses = []
    for (const [requestId, rustEvents] of rustByRequestId.entries()) {
        const jsEvents = jsByRequestId.get(requestId)
        const hasValidJsTicket = Array.isArray(jsEvents)
            && jsEvents.some(ev => typeof ev.gateTicketId === 'string' && ev.gateTicketId.length > 0)
        const hasRustTicket = rustEvents.some(ev => typeof ev.gateTicketId === 'string' && ev.gateTicketId.length > 0)
        if (!hasValidJsTicket || !hasRustTicket) {
            gateBypasses.push({
                requestId,
                hasJsRecord: Array.isArray(jsEvents) && jsEvents.length > 0,
                hasValidJsTicket,
                hasRustTicket,
            })
        }
    }

    for (const [requestId, jsEvents] of jsByRequestId.entries()) {
        const hasValidJsTicket = jsEvents.some(ev => typeof ev.gateTicketId === 'string' && ev.gateTicketId.length > 0)
        if (!hasValidJsTicket) {
            gateBypasses.push({
                requestId,
                hasJsRecord: true,
                hasValidJsTicket: false,
                hasRustTicket: rustByRequestId.has(requestId),
            })
        }
    }

    return {
        totalRecords: records.length,
        jsRequests: jsByRequestId.size,
        rustRequests: rustByRequestId.size,
        malformedCount: malformed.length,
        overlapCount: overlaps.length,
        unclosedCount: unclosed.length,
        unmatchedEndCount: unmatchedEnds.length,
        gateBypassCount: gateBypasses.length,
        ok: malformed.length === 0
            && overlaps.length === 0
            && unclosed.length === 0
            && unmatchedEnds.length === 0
            && gateBypasses.length === 0,
        malformed,
        overlaps,
        unclosed,
        unmatchedEnds,
        gateBypasses,
    }
}

export function loadAuditRecordsFromDir(dir) {
    if (!fs.existsSync(dir)) return []
    const files = fs.readdirSync(dir)
        .filter(name => /^(?:js|rust)-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name))
        .sort()
    const records = []
    for (const file of files) {
        const raw = fs.readFileSync(path.join(dir, file), 'utf8')
        for (const line of raw.split(/\r?\n/)) {
            const trimmed = line.trim()
            if (!trimmed) continue
            records.push(JSON.parse(trimmed))
        }
    }
    return records
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
if (isMain) {
    const { dir, allowEmpty } = parseArgs(process.argv.slice(2))
    if (!dir) {
        console.error('Usage: node scripts/qa/check-audit-overlap.mjs --dir <audit-dir> [--allow-empty]')
        process.exit(2)
    }
    const records = loadAuditRecordsFromDir(dir)
    if (records.length === 0 && !allowEmpty) {
        console.error(JSON.stringify({ ok: false, error: 'No audit log records found', dir }, null, 2))
        process.exit(1)
    }
    const report = analyzeAuditRecords(records)
    console.log(JSON.stringify(report, null, 2))
    process.exit(report.ok ? 0 : 1)
}
