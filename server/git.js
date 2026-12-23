// Automatic snapshots of the text layer. Safety net, not a workflow. SPEC.md §9.
// With the notes sync on (SPEC §20.88), each snapshot is followed by a pull and a push of slate-notes, merged by owner.
// The sync runs in a child (scripts/mac-sync.mjs notes): the merge reads and writes whole files, and inside Slate.app this
// process's main thread is the pen's.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ROOT } from './fs.js'
import { hasDevTools } from './devtools.js'
import { enabled } from './edition.js'
import { syncConfig } from '../scripts/lib/sync-config.mjs'
const run = promisify(execFile)
const git = (...args) => run('git', args, { cwd: ROOT, windowsHide: true })
let available = true

// One git job at a time: a snapshot (the timer's or POST /api/snapshot) never commits under a sync's merge.
let chain = Promise.resolve()
const serial = fn => { const p = chain.then(fn); chain = p.catch(() => { }); return p }

export async function ensureRepo() {
  // Never wake Apple's install dialog: without the developer tools `git` is a shim, and an edition without History has
  // no use for snapshots at all (SPEC §21).
  if (!enabled('history')) { available = false; console.log('[git] snapshots are off in this edition'); return }
  if (!hasDevTools()) { available = false; console.warn('[git] no developer tools on this Mac, snapshots disabled'); return }
  try { await run('git', ['--version'], { windowsHide: true }) } catch { available = false; console.warn('[git] not found, snapshots disabled'); return }
  try { await git('rev-parse', '--is-inside-work-tree') }
  catch {
    await git('init', '-q')
    await fs.writeFile(path.join(ROOT, '.gitignore'), '*.assets/\n.DS_Store\n.tmp-*\n_exports/\n')   // _exports/: exported binders, never content (SPEC §20.10)
    console.log('[git] initialised snapshot repo in', ROOT)
  }
}
export const snapshot = () => serial(async () => {
  if (!available) return { skipped: true }
  const { stdout } = await git('status', '--porcelain')
  if (!stdout.trim()) return { clean: true }
  await git('add', '-A')
  await git('-c', 'user.name=slate', '-c', 'user.email=slate@localhost', 'commit', '-q', '-m', `snapshot ${new Date().toISOString()}`)
  return { committed: true }
})

// ---- the notes sync (SPEC §20.88) ------------------------------------------------------------------------------------
let syncing = false, last = null
// Who hears each answer: the app's background copy (server/background.js) starts an assets copy after a pull (SPEC §20.97).
const listeners = new Set()
export const onSynced = fn => { listeners.add(fn) }
// On, or why not. Only the live notes sync (SPEC §20.94): the switch is the repo's slate.config.json, not this root's, so a
// server started on a copy (a suite's, a demo's, a scratchpad clone, all carrying the live .git and its remote) would
// otherwise commit the copy and push it. The root is checked first: on a copy, nothing else matters.
function syncState() {
  const c = syncConfig({ root: ROOT })
  if (c.notLive) return { on: false, reason: `${c.notLive}: a copy never syncs` }
  if (!available) return { on: false, reason: 'no snapshots here (no git, or an edition without History)' }
  if (!enabled('notesSync')) return { on: false, reason: 'this edition has no notes sync' }
  if (!c.on) return { on: false, reason: 'the switch is off (slate.config.json notesSync, or SLATE_NOTES_SYNC)' }
  return { on: true }
}
const syncOn = () => syncState().on
export const syncStatus = () => ({ ...syncState(), running: syncing, last })
// The child's answer is one JSON line: { ok, kind, at, pulled, both, note }. Logged when it says something new — an offline Mac
// writes one line, not one every five minutes.
export function sync({ repo, env }) {
  const s = syncState()   // here too, not only in the callers: nothing starts mac-sync.mjs on a copy
  if (!s.on) return Promise.resolve({ ok: true, kind: 'off', reason: s.reason })
  if (syncing) return Promise.resolve({ ok: true, kind: 'busy' })
  syncing = true
  return serial(() => new Promise(resolve => {
    execFile(process.execPath, [path.join(repo, 'scripts', 'mac-sync.mjs'), 'notes', '--notes', ROOT, '--json'], { cwd: repo, env, timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      let r = null
      try { r = JSON.parse(String(stdout).trim().split('\n').pop()) } catch { }
      if (!r) r = { ok: false, kind: 'error', at: new Date().toISOString(), note: String(stderr || err?.message || 'no answer').trim().split('\n').pop().slice(0, 300) }
      const news = r.kind !== last?.kind || r.kind === 'pushed' || r.kind === 'pulled'
      if (news && r.kind !== 'up-to-date' && r.kind !== 'off') console[r.ok ? 'log' : 'warn'](`[sync] ${r.kind}${r.pulled ? ` (${r.pulled} file(s) came down)` : ''}${r.both ? ` (${r.both} file(s) both sides changed, merged by owner)` : ''}${r.note ? `: ${r.note}` : ''}`)
      last = r
      for (const fn of listeners) { try { fn(r) } catch (e) { console.error('[sync]', e.message) } }
      resolve(r)
    })
  })).finally(() => { syncing = false })
}

// Now, not at the next tick: POST /api/notes-sync.
export async function syncNow(ctx) {
  await snapshot()
  return sync(ctx)
}

// `ctx` ({ repo, env }, from server/index.js) lets the tick start the sync; a tick that finds one still running skips.
export function schedule(minutes = 5, ctx = null) {
  // A server started for one job on notes another process commits (the study runner's, SPEC §20.109) makes no commit of its own.
  if (process.env.SLATE_SNAPSHOTS === '0') { console.log('[git] SLATE_SNAPSHOTS=0: no timed snapshots from this server'); return }
  // switched on, on a copy: said once, so whoever started this server knows it will not sync
  const c = syncConfig({ root: ROOT })
  if (ctx && c.notLive && c.switched && enabled('notesSync')) console.log(`[sync] the notes sync is on, but ${c.notLive}: this server never syncs (SPEC §20.94)`)
  const tick = async () => {
    if (syncing) return
    await snapshot()
    if (ctx && syncOn()) await sync(ctx)
  }
  const t = setInterval(() => tick().catch(e => console.error('[git]', e.message)), minutes * 60 * 1000)
  t.unref()
}
