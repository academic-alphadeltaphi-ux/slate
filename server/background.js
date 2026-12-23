// Work the app does on its own, in the background (SPEC §20.97): the *.assets/ copy with the remote, and handwriting
// recognition after ink is saved. Each runs as a child process, so Electron's main thread — the pen's — only starts
// timers; nothing here is inside the snapshot's git queue (server/git.js), and nothing here waits on the network.
//
//   assets  `scripts/mac-sync.mjs assets` (down, the PDFs without words read, then up, SPEC §20.133): two minutes after start, a minute after
//           a wake, every hour, and two minutes after a notes pull that brought files (at most once every fifteen minutes
//           for that reason). On when the notes sync is on for this root and `assets` names a remote.
//   ink     `scripts/hwr.mjs --page <rel> --json`, 90 s after the last layout save of a page that holds ink, one page at a
//           time; and the sweep, `scripts/hwr.mjs --json` (its ten-minute settle), three minutes after start, after a wake
//           and every three hours. On a Mac, in an edition with handwriting, on the live notes only (a suite's or a demo's
//           server never recognises in the background).
//
// The logic is pure — lanes, a debounced page queue, a clock that notices a wake — with timers and the child injected, so
// scripts/test-background.mjs drives it without a port. SLATE_BACKGROUND=0 turns all of it off; SLATE_INK_LANE=1 turns the
// ink lane on for a root that is not the live one (a suite); SLATE_INK_SETTLE_MS shortens the 90 s.
import { execFile } from 'node:child_process'
import path from 'node:path'

const MIN = 60_000

// ---- a lane: one child at a time; a request during a run runs it once more after ----------------------------------------
// run(reason) → Promise<result>; on() → whether the lane may run now. → { request(reason), status() }
export function lane(name, { run, on = () => true, log = () => { }, now = Date.now } = {}) {
  let running = null, again = null, last = null
  const start = reason => {
    running = { reason, since: now() }
    let p
    try { p = Promise.resolve(run(reason)) } catch (e) { p = Promise.reject(e) }   // started now, not a tick later
    return p.catch(e => ({ ok: false, kind: 'error', note: e.message }))
      .then(r => {
        last = { ...r, reason, at: r?.at || new Date(now()).toISOString() }
        if (r && (r.ok === false || r.kind === 'partial')) log(`[${name}] ${r.kind || 'failed'}${r.note ? `: ${r.note}` : ''}`)
        running = null
        if (again) { const a = again; again = null; return request(a) }
        return last
      })
  }
  function request(reason) {
    if (!on()) return Promise.resolve({ ok: true, kind: 'off' })
    if (running) { again = again || reason; return Promise.resolve({ ok: true, kind: 'queued' }) }
    return start(reason)
  }
  return { request, status: () => ({ on: !!on(), running: running ? running.reason : null, last }) }
}

// ---- the ink queue: a page is recognised once its saves have been quiet for `settle` ------------------------------------
// run(rel) → Promise<result>; a result that says no runner (exit 3, `ok: false` with a note) holds every page for `backoff`.
export function inkQueue({ run, on = () => true, settle = 90_000, backoff = 10 * MIN, timers = { setTimeout, clearTimeout }, now = Date.now, log = () => { } } = {}) {
  const waiting = new Map(), queue = []
  let busy = false, heldUntil = 0, last = null
  const drain = async () => {
    if (busy) return
    busy = true
    try {
      while (queue.length) {
        if (now() < heldUntil) { queue.length = 0; break }
        const rel = queue.shift()
        const r = await Promise.resolve().then(() => run(rel)).catch(e => ({ ok: false, note: e.message }))
        last = { page: rel, at: new Date(now()).toISOString(), ...r }
        if (r?.unavailable) { heldUntil = now() + backoff; log(`[ink] no recogniser (${r.note || 'unavailable'}): pages wait ${Math.round(backoff / MIN)} min`) }
        else if (r && r.ok === false) log(`[ink] ${rel}: ${r.note || 'failed'}`)
      }
    } finally { busy = false }
  }
  // a layout save of a page that holds ink: (re)start its quiet period
  function saved(rel) {
    if (!on() || now() < heldUntil) return false
    timers.clearTimeout(waiting.get(rel))
    const t = timers.setTimeout(() => { waiting.delete(rel); if (!queue.includes(rel)) queue.push(rel); drain() }, settle)
    t?.unref?.()
    waiting.set(rel, t)
    return true
  }
  return { saved, drain, status: () => ({ on: !!on(), waiting: waiting.size, queued: queue.length, busy, heldUntil: heldUntil > now() ? new Date(heldUntil).toISOString() : null, last }) }
}

// ---- the clock: a one-minute heartbeat; a gap of three minutes or more is a wake ----------------------------------------
// jobs: [{ name, every, first }] (ms). tick(at) → the names due now, plus 'wake' when the heartbeat slept.
export function clock(jobs, { start = Date.now(), wakeGap = 3 * MIN } = {}) {
  const next = new Map(jobs.map(j => [j.name, start + (j.first ?? j.every)]))
  let lastTick = start
  return {
    tick(at) {
      const due = []
      if (at - lastTick >= wakeGap) due.push('wake')
      lastTick = at
      for (const j of jobs) if (at >= next.get(j.name)) { due.push(j.name); next.set(j.name, at + j.every) }
      return due
    },
  }
}

// ---- a child: one of slate's scripts, its last JSON line ------------------------------------------------------------------
const lastJson = text => { for (const l of String(text || '').trim().split('\n').reverse()) { try { const v = JSON.parse(l); if (v && typeof v === 'object') return v } catch { } } return null }
export function child(repo, env, script, args, timeoutMs) {
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(repo, 'scripts', script), ...args], { cwd: repo, env, timeout: timeoutMs, killSignal: 'SIGTERM', maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const j = lastJson(stdout)
      if (j) return resolve({ ...j, ...(err?.code === 3 ? { unavailable: true } : {}) })
      if (err?.killed) return resolve({ ok: false, kind: 'stopped', note: `stopped after ${Math.round(timeoutMs / MIN)} min` })
      resolve({ ok: !err, kind: err ? 'error' : 'done', note: String(stderr || err?.message || '').trim().split('\n').pop()?.slice(0, 300) || undefined })
    })
  })
}

// ---- wiring, for server/index.js ------------------------------------------------------------------------------------------
// ctx: { repo, env, root, assetsOn(): bool, inkOn(): bool }. → { inkSaved(rel), afterSync(result), status() }
export function start(ctx, { log = (...a) => console.log(...a) } = {}) {
  if (process.env.SLATE_BACKGROUND === '0') { const off = { on: false }; return { inkSaved: () => false, afterSync: () => { }, status: () => ({ assets: off, ink: off }) } }
  const env = { ...ctx.env, SLATE_ROOT: ctx.root, ELECTRON_RUN_AS_NODE: '1' }
  const assets = lane('assets', { on: ctx.assetsOn, log, run: () => child(ctx.repo, env, 'mac-sync.mjs', ['assets', '--notes', ctx.root, '--json'], 60 * MIN) })
  const sweep = lane('ink sweep', { on: ctx.inkOn, log, run: () => child(ctx.repo, env, 'hwr.mjs', ['--json', '--root', ctx.root], 30 * MIN) })
  const ink = inkQueue({
    on: ctx.inkOn, log, settle: Number(process.env.SLATE_INK_SETTLE_MS) || 90_000,
    run: rel => child(ctx.repo, env, 'hwr.mjs', ['--page', rel, '--json', '--root', ctx.root], 5 * MIN),
  })
  const later = (ms, fn) => setTimeout(fn, ms).unref()
  const c = clock([{ name: 'assets', every: 60 * MIN, first: 2 * MIN }, { name: 'sweep', every: 3 * 60 * MIN, first: 3 * MIN }])
  setInterval(() => {
    const due = c.tick(Date.now())
    // after a wake the network takes a moment to come back (2026-11-18: the job's steps failed on DNS right after one), and
    // what fell due while asleep is that same copy and sweep: one of each, a minute later
    if (due.includes('wake')) return later(MIN, () => { assets.request('wake'); sweep.request('wake') })
    if (due.includes('assets')) assets.request('hourly')
    if (due.includes('sweep')) sweep.request('every 3 h')
  }, MIN).unref()
  let pullAt = 0
  return {
    inkSaved: rel => ink.saved(rel),
    // the notes sync's answer (server/git.js): the server sends its assets up before it pushes, so a pull is news
    afterSync(r) {
      if (r?.kind !== 'pulled' || Date.now() - pullAt < 15 * MIN) return
      pullAt = Date.now()
      later(2 * MIN, () => assets.request('after a pull'))
    },
    status: () => ({ assets: assets.status(), ink: { ...ink.status(), sweep: sweep.status() } }),
  }
}
