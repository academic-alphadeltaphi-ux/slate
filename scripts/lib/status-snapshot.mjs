// The watchers' snapshot (SPEC §20.77): a small, secret-free copy of the run status, kept outside ~/Desktop. macOS keeps a
// LaunchAgent out of ~/Desktop (TCC), so ~/.slate-keepawake/heartbeat.sh — the status Helper reads from Drive — and
// keepawake.sh — the Mac held awake until today's run closes — could not open Hub/_brain.json: launchd's python got
// "Operation not permitted" and the heartbeat uploaded empty runs (2026-10-27). The brain writes what they need where
// they can read it, each time it saves.
//
// Only the student's own install writes it: the root must be the install's notes folder (not a --root or SLATE_ROOT — a test, a
// clone, the scenario harness), and ~/.slate-keepawake must already exist, which a brother's kit never has. Runs and
// counts only — no tasks, pages or decisions. Never throws: the watchers' copy must not fail a decision.
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { readJson, writeAtomic } from './problems.mjs'
import { localStamp } from './terms.mjs'
import { configuredRoot, DEFAULT_ROOT } from './root.mjs'

export const SNAPSHOT_DIR = () => path.join(os.homedir(), '.slate-keepawake')
export const SNAPSHOT_FILE = (dir = SNAPSHOT_DIR()) => path.join(dir, 'snapshot.json')
const RUNS = 5, NOTE = 300

const count = v => (Array.isArray(v) ? v.length : Number.isInteger(v) ? v : null)
const lastCommit = root => new Promise(res => execFile('git', ['-C', root, 'log', '-1', '--format=%cI'], { timeout: 5000 }, (e, out) => res(e ? null : out.trim() || null)))

// brain + Hub/_sync-state.json + Hub/_study-queue.json + the notebooks' last commit → the snapshot. Pure.
export function buildSnapshot({ brain, sync, queue, commit = null, now = new Date() }) {
  return {
    version: 1,
    writtenAt: localStamp(now),
    current: brain?.current || null,
    runs: (brain?.runs || []).slice(-RUNS).map(r => ({ id: r.id, startedAt: r.startedAt || null, endedAt: r.endedAt || null, note: r.note ? String(r.note).slice(0, NOTE) : null, decisions: count(r.decisions) })),
    syncLastRun: sync?.lastRun || null,
    studyQueue: { updatedAt: queue?.updatedAt || null, ready: count(queue?.ready), blocked: count(queue?.blocked), confirmed: count(queue?.confirmed) },
    notebooksLastCommit: commit,
  }
}

// → { written: true, file, snapshot } or { written: false, reason }. `dir` and `installRoot` are for the test.
export async function writeStatusSnapshot(root, brain, { dir = SNAPSHOT_DIR(), installRoot = configuredRoot() || DEFAULT_ROOT } = {}) {
  try {
    if (path.resolve(root) !== path.resolve(installRoot)) return { written: false, reason: `${root} is not the install's notes folder` }
    if (!(await fs.stat(dir).then(s => s.isDirectory(), () => false))) return { written: false, reason: `${dir} does not exist` }
    const hub = path.join(root, 'Hub')
    const [sync, queue, commit] = await Promise.all([readJson(path.join(hub, '_sync-state.json'), null), readJson(path.join(hub, '_study-queue.json'), null), lastCommit(root)])
    const snapshot = buildSnapshot({ brain, sync, queue, commit }), file = SNAPSHOT_FILE(dir)
    await writeAtomic(file, JSON.stringify(snapshot, null, 1) + '\n')
    return { written: true, file, snapshot }
  } catch (e) { return { written: false, reason: e.message } }
}
