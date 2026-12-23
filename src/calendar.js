// The one meeting / test / coverage model (SPEC §20.1). Pure and browser-safe, the src/grade.js pattern:
// the only place COURSES[].meetings is expanded, so a day is a class in every screen or none.
// Imported by scripts/plan.mjs, scripts/lib/calendar.mjs, server/routes/course.js, scripts/review.mjs and
// the client. No I/O, no Date.now() — every function takes its `today` or `now`.
import { COURSES, weeks, weekFor, isoOf, short, TERMS, NO_CLASS, inReadingWeek, inTerm, whereOn } from '../scripts/lib/terms.mjs'
import { SYLLABUS } from '../scripts/lib/syllabus.mjs'
import { torontoToday, torontoHM } from './toronto.js'

// A tutorial that works through the previous week's lecture (`tutorialLag: 1` on the course) is the one per-course
// rule the timetable cannot express. It used to live here, in a table keyed on the student's own course codes — which meant
// the app quietly held a piece of course knowledge that setup never wrote and nothing told a new install about. It is
// a field on the course now, in `scripts/lib/terms.mjs`: the one file a new install rewrites (SPEC §20.48).
export const HOLIDAY_NAMES = { '2026-09-07': 'Labour Day', '2026-10-12': 'Thanksgiving', '2026-12-08': 'make-up day for Monday classes', '2026-12-09': 'study day', '2026-12-10': 'exam period', '2026-12-11': 'exam period', '2027-03-26': 'Good Friday' }
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayOf = iso => new Date(iso + 'T12:00:00')

// ---- dates ----------------------------------------------------------------------------------
export const ISO_RE = /^\d{4}-\d{2}-\d{2}$/
export const addDays = (iso, n) => { const d = dayOf(iso); d.setDate(d.getDate() + n); return isoOf(d) }
export const weekdayOf = iso => DOW[dayOf(iso).getDay()]
export const daysTo = (iso, today) => Math.round((dayOf(iso) - dayOf(today)) / 864e5)
export const relDay = (iso, today) => { const n = daysTo(iso, today); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : n === -1 ? 'yesterday' : n < 0 ? `${-n} days ago` : `in ${n} days` }
// Client date formatting goes through this, never `short(string)`.
export const shortIso = iso => short(dayOf(iso))
export const meetingId = (courseKey, date, kind) => `${courseKey}|${date}|${kind}`
// The syllabus week a meeting belongs to (tutorials may lag the lecture week).
export const lagOf = (courseKey, courses = COURSES) => courses[courseKey]?.tutorialLag || 0
export const syllabusWeekN = (courseKey, kind, weekN, courses = COURSES) => (kind === 'Tutorial' ? weekN - lagOf(courseKey, courses) : weekN)
const codeOf = (courseKey, c) => c?.code || courseKey.replace(/\s+/g, '').slice(0, 6)

// ---- meetings -------------------------------------------------------------------------------
// Every COURSES[k].meetings row on every date in [from, to] (inclusive ISO dates), cancelled on NO_CLASS days,
// in reading weeks, between terms, before a course's published start, or when the outline says so.
// → [{ id, courseKey, course, color, date, day, start, end, where, kind, week:{n,label,dir}|null,
//      topic:{ text, source, page:null }|null, cancelled:string|null, was? }] sorted by date then start.
// `classes`: Claude's word on single classes (Hub/_brain.json `classes`, brain.mjs class), keyed by the timetable's meeting
// id — { as, where, cancel, topic }. `as` is what the class is that day (SPEC §20.93): the meeting keeps its id, shows `as`
// as its kind, keeps the timetable's in `was`, and everything worked out from the kind follows it. A class the calendar
// already cancels stays cancelled.
// A window wider than this is a caller's mistake, not a request: 'to' = 9999-12-31 walks 2.9 million days, and
// because the walk is synchronous it blocks the event loop and takes the whole server down with it. Two years is
// longer than any screen asks for; beyond it the window is clamped rather than obeyed (SPEC §20.20).
export const MAX_SPAN_DAYS = 800
// The kinds a class can be, from the timetable's own rows ('Lecture', 'Tutorial'): what `brain.mjs class --as` accepts.
export const classKinds = (courses = COURSES) => [...new Set(Object.values(courses).flatMap(c => (c.meetings || []).map(m => m.kind)).filter(Boolean))]
export function expandMeetings(from, to, { courses = COURSES, syllabus = SYLLABUS, classes = null } = {}) {
  const out = []
  if (!ISO_RE.test(String(from))) return out
  const last = !ISO_RE.test(String(to)) || daysTo(to, from) > MAX_SPAN_DAYS ? addDays(from, MAX_SPAN_DAYS) : to
  for (let date = from; date <= last; date = addDays(date, 1)) {
    const day = weekdayOf(date)
    for (const [courseKey, c] of Object.entries(courses)) {
      for (const m of c.meetings || []) {
        if (m.day !== day) continue
        const id = meetingId(courseKey, date, m.kind), said = classes?.[id] || null
        const kind = said?.as || m.kind
        const w = inTerm(date) ? weekFor(c.term, date) : null
        // a half course has no classes in the other term at all — not one cancelled "between terms" every week of it: a winter
        // course's Wednesday lecture is not a fall class (SPEC §20.114). Between two terms every course still shows its row cancelled.
        if (inTerm(date) && !w) continue
        const week = w ? { n: w.n, label: w.label, dir: w.dir } : null
        const syl = syllabus[courseKey]?.weeks || null
        const sw = week ? syllabusWeekN(courseKey, kind, week.n, courses) : null
        const entry = syl && sw != null ? syl[sw] || null : null
        let cancelled = null
        if (NO_CLASS.includes(date)) cancelled = HOLIDAY_NAMES[date] || 'no classes'
        else if (inReadingWeek(date)) cancelled = 'reading week'
        else if (!week) cancelled = 'between terms'
        else if (syl && sw < Math.min(...Object.keys(syl).map(Number))) {
          const first = weeks(c.term).find(x => x.n === Math.min(...Object.keys(syl).map(Number)) + (kind === 'Tutorial' ? lagOf(courseKey, courses) : 0))
          cancelled = `course starts ${first ? short(dayOf(first.monday)) : 'later'} (outline)`
        }
        else if (entry && /^no class/i.test(entry.topic || '')) cancelled = `${entry.topic} (outline)`
        else if (entry && kind === 'Tutorial' && /^no tutorial/i.test(entry.tutorial || '')) cancelled = `${entry.tutorial} (outline)`
        if (said?.cancel && !cancelled) cancelled = said.cancel
        const topicText = entry && !/^no class/i.test(entry.topic || '') ? entry.topic : null
        const topic = said?.topic ? { text: said.topic, source: 'claude', page: null } : topicText ? { text: topicText, source: /front page/i.test(syllabus[courseKey]?.source || '') ? 'front page' : 'course outline', page: null } : null
        out.push({ id, courseKey, course: codeOf(courseKey, c), color: c.color || null, date, day, start: m.start, end: m.end, where: said?.where || whereOn(m, date), kind, week, topic, cancelled, ...(kind !== m.kind ? { was: m.kind } : {}) })
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start) || a.courseKey.localeCompare(b.courseKey))
}
// The first non-cancelled meeting of a course whose end is at or after `now` (a Date, read on Toronto's clock, or a Toronto
// 'YYYY-MM-DDTHH:MM' string): the timetable's times are Toronto's (SPEC §20.76).
export function nextMeeting(meetings, courseKey, now) {
  const stamp = typeof now === 'string' ? now.slice(0, 16) : `${torontoToday(now)}T${torontoHM(now)}`
  return meetings.find(m => (!courseKey || m.courseKey === courseKey) && !m.cancelled && `${m.date}T${m.end}` >= stamp) || null
}

// ---- tests and coverage -----------------------------------------------------------------------
const gradingItems = (courseKey, component) => {
  const comps = COURSES[courseKey]?.grading?.components || []
  return comps.filter(c => !component || c.key === component).flatMap(c => (c.items || []).filter(i => i.date).map(i => ({ ...i, component: c.key })))
}
// The next dated grading item on or after `today` — the tests component by default (`component: null` for any
// dated item), falling back to COURSES[k].tests. A tuple is the dated grading item of its date, in whatever component
// (FCS298's quizzes): once the midterm was past, the fallback built Quiz 2 with no coverage, and the plan's window for it
// was the weeks since the midterm, whatever `q2` said (SPEC §20.86). `at` is the item's own slot, when it has one.
// → { key, title, date, coverage, assumed, component, courseKey, at? } | null
const asTest = (i, courseKey) => ({ key: i.key, title: i.label, date: i.date, coverage: i.coverage, assumed: !!i.assumed, component: i.component, courseKey, ...(i.at ? { at: i.at } : {}) })
// …and every one of them, soonest first: the component's dated items while any is left, else the COURSES[k].tests tuples.
function datedTests(courseKey, today, component) {
  const items = gradingItems(courseKey, component).filter(i => i.date >= today).sort((a, b) => a.date.localeCompare(b.date))
  if (items.length) return items.map(i => asTest(i, courseKey))
  return (COURSES[courseKey]?.tests || []).filter(([d]) => d >= today).sort((a, b) => a[0].localeCompare(b[0])).map(([d, title]) => {
    const item = gradingItems(courseKey, null).find(i => i.date === d)
    return item ? asTest(item, courseKey) : { key: `test-${d}`, title: title.split(' · ')[0], date: d, coverage: undefined, assumed: true, component: 'tests', courseKey }
  })
}
export function nextTest(courseKey, today, { component = 'tests' } = {}) {
  return datedTests(courseKey, today, component)[0] || null
}
// The tests work is weighed against (SPEC §20.100): a course's next test and, when it keeps quizzes apart (FCS298, SPEC
// §24.5), its next quiz, whatever their distance, then every other dated one inside its horizon — three weeks for a test,
// two for a quiz, the missed-task rule's (2026-09-29). One per date, soonest first, each with its `horizon` in days. Only the
// next of each was kept before, so ECO227's Test 2 on Tue Dec 8 (Weeks 9–13) was invisible behind the Dec 4 make-up of
// Test 1 (Weeks 1–8): the missed work of Weeks 9–11 had no test near, in the day brief and in `brain.mjs check`.
export const TEST_HORIZON = 21, QUIZ_HORIZON = 14
export function testsAhead(courseKey, today) {
  const apart = (COURSES[courseKey]?.grading?.components || []).some(c => c.key === 'quizzes')
  const out = []
  for (const list of [datedTests(courseKey, today, 'tests'), apart ? datedTests(courseKey, today, 'quizzes').filter(t => t.component === 'quizzes') : []]) {
    list.forEach((t, i) => { const horizon = t.component === 'quizzes' ? QUIZ_HORIZON : TEST_HORIZON; if (i === 0 || daysTo(t.date, today) <= horizon) out.push({ ...t, horizon }) })
  }
  return out.filter((t, i, a) => a.findIndex(x => x.date === t.date) === i).sort((a, b) => a.date.localeCompare(b.date))
}
// Whether words name a test: its call sign — 'Test 1' of 'Test 1 make-up', 'Test 2' of 'Term Test 2', 'Quiz 3'; a title with
// no number, 'Midterm', whole — or its date beside a word of its title ('the Dec 4 make-up', 'Dec 8 test'), or its own
// Quercus url. A bare date names nothing: "Fall-Ex9, due Fri Dec 4" is a hand-in on the test's day, not the test.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function namesTest(words, t) {
  const s = String(words || ''); if (!s || !t?.date) return false
  if (t.url && s.includes(t.url)) return true
  const title = String(t.title || '').split(' · ')[0].trim()
  const call = /(?<![\w-])([A-Za-z][A-Za-z-]*)(?:\s+#?|\s*#)\s*(\d+)(?!\d)/.exec(title)   // a word, a space or #, a number: never 'ECO22 7' of 'ECO227'
  const sign = call ? `${esc(call[1])}\\s*#?\\s*${call[2]}(?!\\d)` : title ? esc(title) : null
  if (sign && new RegExp(`(?<![\\w-])${sign}`, 'i').test(s)) return true
  const kin = [...new Set(title.toLowerCase().match(/[a-z][a-z-]{2,}/g) || [])].map(esc).join('|'); if (!kin) return false
  const [, mo, d] = t.date.split('-').map(Number)
  const date = `(?:${MONTHS[mo - 1]}[a-z]*\\.?\\s+0?${d}|${esc(t.date)})(?!\\d)`, gap = '(?:[^\\w\\n]+[\\w-]+){0,2}?[^\\w\\n]+'
  return new RegExp(`(?<![\\w-])(?:${date}${gap}(?:${kin})(?![\\w-])|(?:${kin})${gap}${date})`, 'i').test(s)
}
// The test a task is weighed against (SPEC §20.100), among `tests` — one course's, already the ones near enough to count: one
// its own words (what, reason, link) name, a named one whose weeks hold the task's week first; else the soonest whose weeks
// hold it. The make-up guides attached to Weeks 9–10 say "the Dec 4 make-up (Test 1 …)": Test 1 is theirs, though Test 2's
// Weeks 9–13 hold the weeks they sit in. `tests[i]` carries its weeks as `window.weeks` (the plan) or `weeks` (check).
export function testOfTask({ weekN = null, words = '' } = {}, tests = []) {
  const holds = t => weekN != null && (t.window?.weeks || t.weeks || []).includes(weekN)
  const soonest = list => [...list].sort((a, b) => a.date.localeCompare(b.date))[0] || null
  const named = (tests || []).filter(t => namesTest(words, t))
  return soonest(named.filter(holds)) || soonest(named) || soonest((tests || []).filter(holds))
}
// The window a test covers. `item.coverage` matching `Weeks a–b` → those term weeks (source 'syllabus'); another
// coverage string ('Chapters 1–3.4') keeps the label with default weeks; none → the week after the previous dated
// item of the same component (else week 1) through the week containing the test (source 'default').
// → { label, weeks:[n], from, to, source:'syllabus'|'default', assumed }
export function coverageWindow(courseKey, item, today) {
  const c = COURSES[courseKey]; if (!c || !item?.date) return null
  const all = weeks(c.term), testWeek = weekFor(c.term, item.date)
  const m = item.coverage && /weeks?\s*(\d+)\s*[–-]\s*(\d+)/i.exec(item.coverage)
  let from = 1, to = testWeek?.n ?? all.length, source = 'default'
  if (m) { from = Number(m[1]); to = Number(m[2]); source = 'syllabus' }
  else {
    const prev = gradingItems(courseKey, item.component || 'tests').filter(i => i.date < item.date).sort((a, b) => a.date.localeCompare(b.date)).pop()
    const pw = prev && weekFor(c.term, prev.date)
    if (pw) from = pw.n + 1
    if (item.coverage) source = 'syllabus'
  }
  const win = all.filter(w => w.n >= from && w.n <= to).map(w => w.n)
  return { label: item.coverage || `Weeks ${from}–${to}`, weeks: win, from, to, source, assumed: !!item.assumed || !m }   // assumed: the weeks are a default, not a published window
}
// This course's future tests: the syllabus (grading items, else COURSES[k].tests) united with hub.tests (Quercus rows carry a url),
// one per date, soonest first, each with inDays, weekN and its coverage window.
export function testsFor(courseKey, hub, today) {
  const c = COURSES[courseKey]; if (!c) return []
  const rows = new Map()
  const put = r => { const cur = rows.get(r.date); rows.set(r.date, cur ? { ...cur, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v != null && v !== '')), title: cur.title, note: cur.note } : r) }
  // a tuple is the grading item of its date, in any component (a quiz in a course that keeps quizzes apart, SPEC §20.86)
  const items = gradingItems(courseKey, 'tests'), dated = gradingItems(courseKey, null)
  for (const [date, title] of c.tests || []) { const item = items.find(i => i.date === date) || dated.find(i => i.date === date); put({ courseKey, course: codeOf(courseKey, c), color: c.color || null, key: item?.key || `test-${date}`, title: item?.label || title.split(' · ')[0], date, note: 'syllabus', url: null, coverage: item?.coverage, assumed: !!item?.assumed, component: item?.component || 'tests' }) }
  for (const i of items) if (!rows.has(i.date)) put({ courseKey, course: codeOf(courseKey, c), color: c.color || null, key: i.key, title: i.label, date: i.date, note: 'syllabus', url: null, coverage: i.coverage, assumed: !!i.assumed, component: 'tests' })
  for (const t of hub?.tests || []) if (t.courseKey === courseKey && t.date) put({ courseKey, course: t.course || codeOf(courseKey, c), color: c.color || null, key: `quercus-${t.date}`, title: t.title, date: t.date, note: t.note || 'from Quercus', url: t.url || null })
  return [...rows.values()].filter(r => r.date >= today).sort((a, b) => a.date.localeCompare(b.date))
    .map(r => ({ ...r, inDays: daysTo(r.date, today), weekN: weekFor(c.term, r.date)?.n ?? null, window: coverageWindow(courseKey, { date: r.date, coverage: r.coverage, assumed: r.assumed, component: r.component || 'tests' }, today) }))
}
export { TERMS, NO_CLASS, inReadingWeek, inTerm }
