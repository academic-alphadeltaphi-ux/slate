// The arithmetic of the Study time screen (SPEC §20.81), pure so the suite can check it: which days a view covers, its
// goal, where ‹ and › go, the streaks, and the sums the panels draw. Days are Toronto's ISO dates (§20.76); a session
// counts on the day it started, including one that runs past midnight. A week runs Monday to Sunday.
import { addDays } from './calendar.js'
import { torontoParts } from './toronto.js'

export const KINDS = ['day', 'week', 'month', 'all']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const noon = iso => new Date(iso + 'T12:00:00')
export const monthName = iso => MONTHS[Number(iso.slice(5, 7)) - 1]
export const mondayOf = iso => addDays(iso, -((noon(iso).getDay() + 6) % 7))
const lastOfMonth = iso => { const d = noon(iso.slice(0, 8) + '01'); d.setMonth(d.getMonth() + 1); d.setDate(0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const shiftMonth = (iso, n) => { const d = noon(iso.slice(0, 8) + '01'); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01` }

// The sessions with what the screen needs: their Toronto day, minute of the day they start and end (an end past midnight
// is over 1440), course code and pigment.
export function shape(sessions, courses = {}) {
  return sessions.map(s => {
    const a = torontoParts(new Date(s.start)), b = torontoParts(new Date(s.end))
    const m = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
    const c = courses[s.courseKey] || {}
    return { ...s, day: a.date, from: a.time.slice(0, 5), to: b.time.slice(0, 5), a: m(a.time), b: (b.date === a.date ? 0 : 1440) + m(b.time), code: c.code || null, color: c.color || null }
  }).sort((x, y) => x.start.localeCompare(y.start))
}
export const sumByDay = S => { const o = {}; for (const s of S) o[s.day] = (o[s.day] || 0) + s.latentS; return o }

// The days a view covers and its goal (the week's, spread evenly: a day is a seventh, a month its days' share). All time
// has no goal and runs from the first session to today.
export function periodOf(kind, anchor, { today, first, goalWeekS }) {
  if (kind === 'day') return { kind, from: anchor, to: anchor, goal: goalWeekS / 7 }
  if (kind === 'week') { const m = mondayOf(anchor); return { kind, from: m, to: addDays(m, 6), goal: goalWeekS } }
  if (kind === 'month') { const f = anchor.slice(0, 8) + '01', l = lastOfMonth(anchor); return { kind, from: f, to: l, goal: goalWeekS * Number(l.slice(8)) / 7 } }
  return { kind: 'all', from: first || today, to: today, goal: null }
}
export const isCurrent = (P, today) => P.from <= today && today <= P.to
// Where ‹ (-1) and › (+1) take the anchor; null where there is nowhere to go (the future, or All time).
export function shift(kind, anchor, dir, today) {
  if (kind === 'all') return null
  const next = kind === 'day' ? addDays(anchor, dir) : kind === 'week' ? addDays(mondayOf(anchor), 7 * dir) : shiftMonth(anchor, dir)
  const start = kind === 'week' ? mondayOf(next) : kind === 'month' ? next.slice(0, 8) + '01' : next
  return dir > 0 && start > today ? null : next
}

// Days in a row with a session: the run that ends today (or yesterday, while today has none yet) and the longest.
export function streaks(byDay, today) {
  const days = Object.keys(byDay).filter(d => byDay[d] > 0).sort()
  let best = 0, run = 0, prev = null
  for (const d of days) { run = prev && addDays(prev, 1) === d ? run + 1 : 1; best = Math.max(best, run); prev = d }
  let cur = 0
  for (let d = byDay[today] ? today : addDays(today, -1); byDay[d]; d = addDays(d, -1)) cur++
  return { cur, best }
}

export const inPeriod = (S, P) => S.filter(s => s.day >= P.from && s.day <= P.to)
export const total = S => S.reduce((a, s) => a + s.latentS, 0)
export const perCourse = S => { const o = {}; for (const s of S) if (s.courseKey) o[s.courseKey] = (o[s.courseKey] || 0) + s.latentS; return o }
// The month's weeks — those whose Monday is in it (four, or five) — each with the seconds per course studied on that
// month's days in it. The scrap of a week before the first Monday (Oct 1–4) gets a column only if he studied in it, so
// the grid never hides an hour of the month (the student, 2026-10-28: "the month should only show 4 weeks").
export function monthWeeks(S, P) {
  const out = []
  for (let m = mondayOf(P.from); m <= P.to; m = addDays(m, 7)) {
    const from = m < P.from ? P.from : m, to = addDays(m, 6) > P.to ? P.to : addDays(m, 6)
    const byCourse = perCourse(S.filter(s => s.day >= from && s.day <= to))
    if (m < P.from && !Object.keys(byCourse).length) continue
    out.push({ monday: m, from, to, byCourse })
  }
  return out
}
// The comparison card: the period before, and for the current week, the week before up to the same weekday.
export function before(kind, P, byDay, today) {
  const sum = (a, b) => Object.entries(byDay).filter(([d]) => d >= a && d <= b).reduce((x, [, v]) => x + v, 0)
  if (kind === 'day') return { label: 'Day before', s: sum(addDays(P.from, -1), addDays(P.from, -1)), note: addDays(P.from, -1) }
  if (kind === 'week') {
    const f = addDays(P.from, -7), s = sum(f, addDays(f, 6))
    const sameDay = isCurrent(P, today) ? sum(f, addDays(today, -7)) : null
    return { label: 'Week before', s, sameDay, note: today }
  }
  if (kind === 'month') { const f = shiftMonth(P.from, -1); return { label: 'Last month', s: sum(f, lastOfMonth(f)), note: f } }
  const weeks = Math.max(1, Math.round((noon(mondayOf(P.to)) - noon(mondayOf(P.from))) / (7 * 86400000)) + 1)
  return { label: 'Avg week', s: sum(P.from, P.to) / weeks, weeks }
}
// The week's running total against the even line to the goal: what is behind or ahead, and what is left a day. Today
// counts as a day left — it is not over.
export function pace(P, byDay, today, goal) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(P.from, i))
  let c = 0
  const points = [{ i: 0, s: 0 }]
  days.forEach((d, i) => { if (d < today || (d === today && byDay[d])) { c += byDay[d] || 0; points.push({ i: i + 1, s: c }) } })
  const done = isCurrent(P, today) ? days.indexOf(today) : today > P.to ? 7 : 0   // whole days behind us
  const left = 7 - done
  const even = goal * done / 7
  return { points, total: c, behind: Math.max(0, even - c), ahead: Math.max(0, c - even), left, perDay: left ? Math.max(0, goal - c) / left : 0, days }
}
