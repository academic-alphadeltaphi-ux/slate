// The course's clock (SPEC §20.76). Every date and time slate files, compares or shows is Toronto's — the zone the
// timetable in scripts/lib/terms.mjs, Quercus's due dates and the Google calendar live in — whatever zone the Mac is in.
// On a Mac abroad, reading the Mac's zone put a 23:59 deadline at 18:59 and moved a Quercus hand-in onto the next day,
// away from its task. Pure and browser-safe: scripts, the server and the client share it. The rule: an instant (now, a
// Quercus stamp, a file's mtime) is read through these, never through getHours(), getDate() or toLocaleDateString()
// without a timeZone. A Date made at local noon from an ISO date — the day arithmetic in terms.mjs and src/calendar.js —
// names the same day in every zone and stays as it is.
export const TZ = 'America/Toronto'
const PARTS = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'longOffset' })
const pad = n => String(n).padStart(2, '0')
// An instant on Toronto's wall clock: { date: '2026-12-11', time: '23:59:59', offset: '-05:00' } (-04:00 until 2026-11-01).
export function torontoParts(d = new Date()) {
  const p = Object.fromEntries(PARTS.formatToParts(d instanceof Date ? d : new Date(d)).map(x => [x.type, x.value]))
  let off = p.timeZoneName === 'GMT' || p.timeZoneName === 'UTC' ? '+00:00' : p.timeZoneName.replace(/^(GMT|UTC)/, '')
  if (/^[+-]\d$/.test(off)) off = off[0] + '0' + off[1]
  if (/^[+-]\d{2}$/.test(off)) off += ':00'
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}`, offset: off }
}
export const torontoToday = (d = new Date()) => torontoParts(d).date
export const torontoHM = (d = new Date()) => torontoParts(d).time.slice(0, 5)
// An instant as a Toronto ISO stamp: '2026-11-05T13:00:00-05:00'.
export const stampOf = (d = new Date()) => { const p = torontoParts(d); return `${p.date}T${p.time}${p.offset}` }
const offsetMs = off => { const m = /^([+-])(\d{2}):(\d{2})$/.exec(off); return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000 : 0 }
// The stamp of a Toronto wall-clock time on a date, with the offset Toronto has at that moment (DST-correct):
// stampFor('2026-10-30', '23:59') → '2026-10-30T23:59:00-04:00'. Seconds are optional.
export function stampFor(dateIso, hhmm) {
  const [y, m, d] = String(dateIso).split('-').map(Number), [hh, mi, ss = 0] = String(hhmm).split(':').map(Number)
  const wall = Date.UTC(y, m - 1, d, hh, mi, ss)
  let t = wall
  for (let i = 0; i < 2; i++) t = wall - offsetMs(torontoParts(new Date(t)).offset)
  return `${dateIso}T${pad(hh)}:${pad(mi)}:${pad(ss)}${torontoParts(new Date(t)).offset}`
}
// An ISO string on Toronto's clock: an instant with Z or an offset is converted ('2026-12-12T04:59:59Z' → Dec 11 23:59);
// a date alone is itself, time null; a wall time without an offset is already Toronto's and is read as written.
export function partsOf(iso) {
  const v = String(iso || '')
  if (!/T/.test(v)) return { date: v.slice(0, 10), time: null }
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(v)) { const d = new Date(v); if (!Number.isNaN(d.getTime())) { const p = torontoParts(d); return { date: p.date, time: p.time.slice(0, 5) } } }
  return { date: v.slice(0, 10), time: v.slice(11, 16) || null }
}
// The Toronto day of anything a caller holds: an ISO date, a stamp (converted), or a Date (an instant).
export const torontoDayOf = x => (x instanceof Date ? torontoToday(x) : partsOf(x).date)
// toLocaleString on Toronto's clock, for a screen: fmtToronto(page.modified, { month: 'short', day: 'numeric' }).
export const fmtToronto = (d, opts = {}, locale = 'en-CA') => new Date(d).toLocaleString(locale, { ...opts, timeZone: TZ })
