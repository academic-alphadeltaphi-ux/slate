// Where the student is, and what his clock says (SPEC §20.136, §20.138). One source for all of Slate: the hour the morning run starts, the
// hours he works, the hours he reads in Today's work. Wire says it on the server (his phone's zone), the Mac's own setting on
// the Mac; none known, Toronto. Slate's days stay Toronto's (src/toronto.js): this only turns an hour of one into an hour of the
// other. The brothers' edition has no Today's work, and is always on Toronto's clock here.
//
// Environment (all optional): SLATE_ZONE names his zone by hand ("silent": Wire not answering, for tests); SLATE_WIRE, Wire's
// command (~/.local/bin/wire); SLATE_STATE_DIR (~/.local/state/slate-server), where the gate keeps the last zone Wire gave.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { stampFor } from '../../src/toronto.js'
import { THIS } from '../../src/edition.js'

export const TORONTO = 'America/Toronto'
const ZONE_KEPT = 14 * 24 * 3600e3, MIN = 60e3
const env = process.env
export const platform = () => env.SLATE_GATE_PLATFORM || process.platform
export const stateDir = () => env.SLATE_STATE_DIR || path.join(os.homedir(), '.local', 'state', 'slate-server')
const memoryFile = () => path.join(stateDir(), 'morning-gate.json')
const readJson = p => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }
export const validZone = z => { try { return typeof z === 'string' && !!z && !!new Intl.DateTimeFormat('en', { timeZone: z }) } catch { return false } }
// A zone by its city, as Wire says it.
const CITY = { 'America/Montreal': 'Montréal' }
export const cityOf = zone => CITY[zone] || String(zone).split('/').pop().replace(/_/g, ' ')

// An instant on a zone's wall clock → { date, min }. The system's `date` knows the zones; Node carries its own copy, which has
// had Morocco an hour off (SPEC §20.76). Node's answer stands where `date` gives none.
const clocks = new Map()
export function wallClock(ms, zone) {
  const sec = Math.floor(ms / 1000), key = `${zone}|${sec}`
  if (clocks.has(key)) return clocks.get(key)
  let out = null
  if (validZone(zone)) for (const at of [['-d', `@${sec}`], ['-r', String(sec)]]) {
    const r = spawnSync('date', [...at, '+%Y-%m-%d %H:%M'], { env: { TZ: zone, LC_ALL: 'C', PATH: '/bin:/usr/bin' }, encoding: 'utf8', timeout: 5000 })
    const m = r.status === 0 && /^(\d{4}-\d\d-\d\d) (\d\d):(\d\d)$/.exec(r.stdout.trim())
    if (m) { out = { date: m[1], min: Number(m[2]) * 60 + Number(m[3]) }; break }
  }
  if (!out) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: validZone(zone) ? zone : TORONTO, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map(x => [x.type, x.value]))
    out = { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }
  }
  clocks.set(key, out)
  return out
}
// The instant a zone's clock shows `min` past midnight on a date.
export function instantOf(date, min, zone) {
  const wall = Date.parse(date + 'T00:00:00Z') + min * MIN
  let t = wall
  for (let i = 0; i < 3; i++) { const c = wallClock(t, zone); t += wall - (Date.parse(c.date + 'T00:00:00Z') + c.min * MIN) }
  return t
}

// The Mac's own zone, read from the system each time: a process keeps the zone it was started in, and Slate stays open through
// a flight.
function macZone() {
  if (validZone(env.TZ)) return env.TZ
  try { const z = fs.readlinkSync('/etc/localtime').split('/zoneinfo/')[1]; if (validZone(z)) return z } catch { }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || TORONTO
}
// His zone → { zone, from }. Wire's answer (his phone's, else his Mac's, else Toronto); silent, the last one it gave; the Mac
// has no Wire, so there it is the Mac's own.
export function zoneNow({ now = Date.now(), keep = false } = {}) {
  const forced = env.SLATE_ZONE
  let zone = null, from = null
  if (forced && forced !== 'silent') { zone = forced; from = 'his phone' }
  else if (!forced && platform() === 'darwin') return { zone: macZone(), from: 'this Mac' }
  else if (!forced) {
    const r = spawnSync(env.SLATE_WIRE || path.join(os.homedir(), '.local', 'bin', 'wire'), ['status'], { encoding: 'utf8', timeout: 15e3, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 << 20 })
    let tz = null
    try { tz = r.status === 0 ? JSON.parse(r.stdout).tz : null } catch { }
    if (tz) { zone = typeof tz === 'string' ? tz : tz.zone; from = tz.source === 'default' ? 'Wire has no zone for him' : `his ${tz.source || 'phone'}` }
  }
  const kept = readJson(memoryFile())
  if (validZone(zone)) {
    if (keep && (kept?.zone !== zone || now - Date.parse(kept.at) > 3600e3 || !kept.at)) {
      try { fs.mkdirSync(stateDir(), { recursive: true }); fs.writeFileSync(memoryFile() + '.tmp', JSON.stringify({ zone, at: new Date(now).toISOString() }) + '\n'); fs.renameSync(memoryFile() + '.tmp', memoryFile()) } catch { }
    }
    return { zone, from }
  }
  if (validZone(kept?.zone) && now - Date.parse(kept.at) < ZONE_KEPT) return { zone: kept.zone, from: 'the last zone Wire gave' }
  return { zone: TORONTO, from: 'no zone known' }
}

// His zone for a reader of the day: asked at most once a minute, so a screen that polls does not start Wire each time.
let last = null
export function hisZone() {
  if (THIS.work === false) return TORONTO
  const key = env.SLATE_ZONE || ''
  if (!last || last.key !== key || Date.now() - last.at > 60e3) last = { key, at: Date.now(), zone: zoneNow().zone }
  return last.zone
}
// His clock on a date → { zone, city, shift }: `shift` is how many minutes it is ahead of Toronto's, at that date's noon (360 in
// Paris, −180 in Los Angeles, 0 at home), so a minute of Slate's day plus `shift` is the same instant on his clock.
export function clockOn(date, zone = hisZone()) {
  if (zone === TORONTO) return { zone, city: 'Toronto', shift: 0 }
  const c = wallClock(Date.parse(stampFor(date, '12:00')), zone)
  return { zone, city: cityOf(zone), shift: Math.round((Date.parse(c.date + 'T00:00:00Z') - Date.parse(date + 'T00:00:00Z')) / MIN) + c.min - 720 }
}
