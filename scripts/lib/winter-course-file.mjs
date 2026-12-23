// The course file across the move of the winter's first Monday (SPEC §21.18). courses.json is the student's: their Claude
// wrote it from the outlines, with the calendar and the week numbers of the release it had. Two things in it can be wrong
// since: a calendar copied from the first releases' example, whose winter starts on Jan 4, and winter week numbers counted
// on that calendar. The first is one date. The second is changed only where the numbers themselves say which calendar they
// were counted on; everything else is named, for their Claude to compare with the outline.
import { DEFAULT_CALENDAR } from './courses-render.mjs'

export const OLD_START = '2027-01-04'
const mondays = t => { let n = 0; for (const d = new Date(t.start + 'T12:00:00'), end = new Date(t.end + 'T12:00:00'); d <= end; d.setDate(d.getDate() + 7)) if (!(t.reading || []).includes(d.toISOString().slice(0, 10))) n++; return n }
const WINDOW = /weeks?\s*(\d{1,2})(?:\s*[–-]\s*(\d{1,2}))?/i

// → the changed line, or null. A start their Claude wrote on purpose reads the same as a copied one, so this runs once per install.
export function fixCalendar(doc) {
  const w = doc?.calendar?.winter; if (w?.start !== OLD_START) return null
  w.start = DEFAULT_CALENDAR.winter.start
  return `courses.json said the winter starts on ${OLD_START}; it says ${w.start} now`
}
// `moved`: the courses whose notebook was on the old numbering. → { changed: [line], check: [line] }
export function fixWeekNumbers(doc, moved) {
  const cal = doc.calendar || {}, fall = { ...DEFAULT_CALENDAR.fall, ...(cal.fall || {}) }, winter = { ...DEFAULT_CALENDAR.winter, ...(cal.winter || {}) }
  const changed = [], check = []
  for (const key of moved) {
    const c = doc.courses?.[key]; if (!c || c.term === 'F') continue
    const first = c.term === 'Y' ? mondays(fall) + 1 : 1, last = first + mondays(winter) - 1
    const wks = doc.syllabus?.[key]?.weeks, has = n => wks?.[n] != null, ahead = Object.keys(wks || {}).map(Number).filter(n => n >= first)
    if (ahead.length) {
      // a topic for a week past the last one, or none for the first while the second has one: counted with the Jan 4 week in
      if ((has(last + 1) || (!has(first) && has(first + 1))) && !(has(first) && has(first + 1) && has(last + 1))) {
        doc.syllabus[key].weeks = Object.fromEntries(Object.entries(wks).map(([n, w]) => [Number(n) > first ? String(n - 1) : n, w]))
        changed.push(`${key}: the winter topics in courses.json moved one week number down, with their dates (Week ${first} is ${winter.start})`)
      } else check.push(`${key}: the winter topics in courses.json (weeks ${Math.min(...ahead)}–${Math.max(...ahead)})`)
    }
    for (const comp of c.grading?.components || []) for (const it of comp.items || []) {
      const m = WINDOW.exec(it.coverage || ''); if (!m || Number(m[2] || m[1]) < first || (it.date && it.date < winter.start)) continue
      check.push(`${key}: ${it.label || comp.label}, which courses.json says covers "${it.coverage}"`)
    }
  }
  return { changed, check }
}
export const CHECK_WORDS = 'Winter week numbers count from Mon Jan 11 now. Compare each of these with the course outline, correct courses.json where it is a week off, run `node scripts/setup.mjs courses write`, then `node scripts/winter-weeks.mjs --checked`'
