// What code can see about a course's open tasks and documents, for the course agent and the critic to decide on (SPEC
// §24.5). Code flags, Claude decides: a flag is a question with its evidence, never a correction. Nothing here writes.
//
// Born of the first live team run (2026-09-29): the course agents were told to re-read every open task one at a time
// and, at medium effort, did not — two tested no link, and the task the team was built for kept its wrong level. What a
// program can test (a path on disk, a date against a level, words against minutes, two tasks on one link) it now tests,
// so the agent's attention goes to the judgment.
//
// checkCourse(root, courseKey, { today }) → { courseKey, course, today, open, flagged, tasks: [...], documents: [...] }
//   tasks[i] = { id, what, kind, level, minutes, graded, attach, due, link, flags: [{ kind, why, suggest? }] }
//   documents[i] = { page, flags: [...] }
import fs from 'node:fs/promises'
import path from 'node:path'
import { COURSES, weeks, weekFor } from './terms.mjs'
import { readJson } from './problems.mjs'
import { readBrain, weekNOf, tickedOnPage } from './brain.mjs'
import { expandMeetings, daysTo, addDays, testsAhead as datedAhead, testOfTask, coverageWindow } from '../../src/calendar.js'

export const READ_WPM = 150                                    // dense course reading with its maths: about 150 words a minute
export const SLIDES_WPM = 60                                   // a deck is studied, not read: graphs and derivations per slide
const NO_LINK_OK = /textbook|in print|print copy|paper|\bbuy\b|borrow|in the room|in class|your own|revision|by hand/i
const exists = p => fs.access(p).then(() => true, () => false)
const wordsIn = s => (String(s || '').match(/[\p{L}\p{N}]+/gu) || []).length
const stripFront = s => String(s || '').replace(/^---\n[\s\S]*?\n---\n?/, '')
const round5 = n => Math.max(10, Math.round(n / 5) * 5)
const tokens = s => new Set(String(s || '').toLowerCase().match(/[a-z0-9]{3,}/g) || [])

// The words a reader meets: the page's own text plus every text layer or transcript beside it in its .assets folder.
export async function wordsOfPage(root, rel) {
  const p = path.join(root, rel)
  const text = await fs.readFile(p, 'utf8').catch(() => null); if (text === null) return null
  let n = wordsIn(stripFront(text))
  const assets = p.replace(/\.md$/, '.assets')
  for (const f of await fs.readdir(assets).catch(() => [])) if (/\.(pdf\.txt|txt)$/i.test(f)) n += wordsIn(await fs.readFile(path.join(assets, f), 'utf8').catch(() => ''))
  return n
}

// What a task's words name of its page, kind by kind (SPEC §20.123): "slides 23–37", "PDF pp. 17–29", "book pp. 271-284,
// 290-296", "pp. 54-98 of 122" (the total is not a page), "§0 and §7", "§12.1–12.5", a book's "3.4, 4.1 and 2.5", "Part 1",
// "Parts 2–3", "questions 1-3 and 5-7", "Q2-Q5", "quiz 2". → { slide, pdf, book, page, section, part, question, quiz }, each
// a list of [lo, hi] with every bound a list of numbers (12.13 → [12, 13], so 12.6 < 12.13); {} when it names none.
// Chapters, weeks and set numbers are names, not parts: "the Chapter 7 slides" is the whole deck.
const NUM = String.raw`\d+(?:\.\d+)*`
const ITEM = p => String.raw`(?:${p})?\s*${NUM}(?:\s*[-–—]\s*(?:${p})?\s*${NUM})?`
const LIST = p => String.raw`(${ITEM(p)}(?:(?:\s*,\s*|\s*&\s*|\s+and\s+)${ITEM(p)})*)`
const KINDS = [
  ['pdf', String.raw`\bPDF\s+(?:pp?\.|pages?)\s*`, ''],
  ['book', String.raw`\bbook\s+(?:pp?\.|pages?)\s*`, ''],
  ['page', String.raw`(?:\bpp?\.|\bpages?)\s*`, ''],
  ['slide', String.raw`\bslides?\s*`, ''],
  ['section', String.raw`\bsections?\s*|(?=§)`, '§'],
  ['part', String.raw`\bparts?\s+`, ''],
  ['question', String.raw`\b(?:questions?|Qs?)\s*`, 'Q'],
  ['quiz', String.raw`\bquiz(?:zes)?\s+`, ''],
]
const KIND_RE = new RegExp(KINDS.map(([, kw, p]) => String.raw`(?:${kw})${LIST(p)}`).join('|'), 'giu')
const DOTTED = /(?<![\d.§$])([1-9]\d*\.\d+)(?:\s*[-–—]\s*(\d+\.\d+))?(?![\d.])/g    // not 0.10, not $2.50
const nums = s => s.split('.').map(Number)
const interval = s => { const [a, b] = s.replace(/[§Q\s]/gi, '').split(/[-–—]/); return [nums(a), nums(b ?? a)] }
export function rangesOf(what) {
  const out = {}, add = (kind, iv) => (out[kind] ||= []).push(iv)
  const rest = String(what || '').replace(KIND_RE, (m, ...g) => {
    const i = g.findIndex((x, j) => j < KINDS.length && x !== undefined)
    for (const item of g[i].split(/\s*,\s*|\s*&\s*|\s+and\s+/)) add(KINDS[i][0], interval(item))
    return ' '
  })
  for (const m of rest.matchAll(DOTTED)) add('section', [nums(m[1]), nums(m[2] ?? m[1])])   // a book's own numbered sections
  return out
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { if (a[i] === undefined) return -1; if (b[i] === undefined) return 1; if (a[i] !== b[i]) return a[i] - b[i] } return 0 }
// two intervals share something: § 12 meets § 12.3, pp. 1–35 meets pp. 35–74
const meet = ([a, b], [c, d]) => cmp(a, [...d, Infinity]) <= 0 && cmp(c, [...b, Infinity]) <= 0
// two tasks name parts that cannot be the same: in some kind both name, no part of one meets a part of the other
export const apart = (x, y) => Object.keys(x).some(k => k in y && !x[k].some(i => y[k].some(j => meet(i, j))))
// two tasks are for different times (SPEC §20.130): two classes, or two weeks. A week does not say which class its work is
// for, so against a class it is another time only when the class is outside that week and the next: Week 4's problem set may
// be the one Week 5's Monday tutorial takes up
export function otherTime(courseKey, x, y) {
  if (x?.class && y?.class) return x.class.date !== y.class.date || x.class.kind !== y.class.kind
  const n = weekNOf(courseKey, x), m = weekNOf(courseKey, y)
  if (n == null || m == null) return false
  if (!x.class && !y.class) return n !== m
  const after = x.class ? n - m : m - n                            // weeks from the task's week to the class's
  return after < 0 || after > 1
}
const label = (k, ivs) => `${{ pdf: 'PDF pp. ', book: 'book pp. ', page: 'pp. ', slide: 'slides ', section: 'sections ' }[k]}${ivs.map(([a, b]) => cmp(a, b) ? `${a.join('.')}–${b.join('.')}` : a.join('.')).join(', ')}`

// The words a task reads on its page (SPEC §20.123): the part its words name, counted in what the page itself can
// measure, else the whole page (wordsOfPage). → { words, part } with part the label of what was counted (null for the
// whole page), or null when the page is missing or a named part cannot be measured on it — never the whole page then.
export async function wordsOfTask(root, rel, what) {
  const r = rangesOf(what)
  delete r.quiz                                                    // which quiz, not a part of the page
  // no part, or just the parts the page's own name gives ("Read Perloff 4.2-4.4" on Perloff 4.2–4.4): the whole page
  const same = (x, y) => JSON.stringify(Object.entries(x).sort()) === JSON.stringify(Object.entries(y).sort())
  if (!Object.keys(r).length || same(r, rangesOf(path.basename(rel, '.md')))) { const words = await wordsOfPage(root, rel); return words == null ? null : { words, part: null } }
  const p = path.join(root, rel)
  const md = await fs.readFile(p, 'utf8').catch(() => null); if (md === null) return null
  // the page's one paged text layer: `[page N]` blocks under a pdf-text header (server/pdf-text.js)
  const assets = p.replace(/\.md$/, '.assets'), layers = []
  for (const f of await fs.readdir(assets).catch(() => [])) {
    if (!/\.pdf\.txt$/i.test(f)) continue
    const text = await fs.readFile(path.join(assets, f), 'utf8').catch(() => '')
    if (/^\[slate pdf-text v\d+ /.test(text)) layers.push(text.split(/^\[page \d+\]$/m).slice(1).map(s => s.trim()))
  }
  if (layers.length !== 1) return null
  const pages = layers[0]
  const cut = /\bbook pp\. ([\d–\-, ]+)/.exec(md)?.[1]
  if (r.slide || r.pdf || r.page || r.book) {
    // a textbook cut (§20.68) is a cover, then the pages its `book pp.` line lists, in order: placed only when they add up
    let toPdf = null
    if (cut) {
      const spans = cut.split(',').map(s => s.trim().split(/[–-]/).map(Number)).filter(([a, b]) => a > 0 && (b ?? a) >= a)
      if (spans.reduce((n, [a, b]) => n + (b ?? a) - a + 1, 0) + 1 === pages.length) toPdf = q => {
        let at = 1
        for (const [a, b = a] of spans) { if (q >= a && q <= b) return at + q - a + 1; at += b - a + 1 }
        return null
      }
    }
    // a deck cut into files numbers its slides on (Ch4Slides_2 holds slides 31–46): by its "31 / 67" footers when they
    // all agree, else a range past the file's end that is exactly the file's length is the whole file
    let shift = 0
    if (r.slide) {
      const foot = pages.map((s, i) => { const m = /(\d+) \/ \d+$/.exec(s); return m ? +m[1] - i - 1 : null }).filter(x => x !== null)
      const lo = Math.min(...r.slide.map(([a]) => a[0])), hi = Math.max(...r.slide.map(([, b]) => b[0]))
      if (foot.length >= pages.length / 2 && foot.every(x => x === foot[0])) shift = foot[0]
      else if (!foot.length && hi > pages.length && hi - lo + 1 === pages.length) shift = lo - 1
    }
    const take = new Set(), named = []
    for (const k of ['slide', 'pdf', 'page', 'book']) {
      if (!r[k]) continue
      const byBook = k === 'book' || (k === 'page' && cut)
      if (byBook && !toPdf) return null
      for (const [[a, ...ra], [b, ...rb]] of r[k]) {
        if (ra.length || rb.length || b < a) return null
        for (let q = a; q <= b; q++) { const n = byBook ? toPdf(q) : k === 'slide' ? q - shift : q; if (!(n >= 1 && n <= pages.length)) return null; take.add(n) }
      }
      named.push(label(k, r[k]))
    }
    return { words: [...take].reduce((n, q) => n + wordsIn(pages[q - 1]), 0), part: named.join(', ') }
  }
  if (r.section) {
    // through the page's own list of them ("- 3.4 Constrained Consumer Choice") and each one's heading in the text
    const listed = [...stripFront(md).matchAll(/^- (\d+(?:\.\d+)*) (.+?)(?: \(with [^)]*\))?\s*$/gm)].map(m => ({ n: nums(m[1]), num: m[1], head: `${m[1]} ${m[2].trim()}` }))
    const lines = pages.join('\n').split('\n').map(l => l.trim())
    // a heading may wrap ("2.5 Calculating the Probability of an Event: The Sample-Point" / "Method"): its first line will do
    const isHead = (l, s) => l.startsWith(s.num + ' ') && s.head.startsWith(l.replace(/-$/, '')) && l.length >= Math.min(s.head.length, s.num.length + 13)
    let last = -1
    for (const s of listed) {
      const at = lines.findIndex(l => isHead(l, s))
      if (at <= last || lines.some((l, i) => i > at && isHead(l, s))) return null
      s.at = last = at
    }
    const take = new Set()
    for (const iv of r.section) {
      const hit = listed.filter(s => meet(iv, [s.n, s.n]))
      if (!hit.length) return null
      hit.forEach(s => take.add(s))
    }
    const words = [...take].reduce((n, s) => n + wordsIn(lines.slice(s.at, listed[listed.indexOf(s) + 1]?.at ?? lines.length).join('\n')), 0)
    return { words, part: label('section', r.section) }
  }
  return null                                                      // a part or a question: nothing on the page counts it
}

// The course's tests ahead, as the plan holds them (src/calendar.js testsAhead, SPEC §20.100): its next test and next quiz,
// and every other dated one inside its horizon, each with the weeks it covers and how near "near" is — three weeks for a
// test, two for a quiz (the student's rule of 2026-09-29: a missed task falls to normal until a test covering it is close).
function testsAhead(courseKey, today) {
  return datedAhead(courseKey, today).map(x => ({ ...x, near: x.horizon, daysLeft: daysTo(x.date, today), weeks: coverageWindow(courseKey, x, today)?.weeks || [] }))
}

export async function checkCourse(root, courseKey, { today } = {}) {
  const info = COURSES[courseKey]; if (!info) throw new Error(`no course ${courseKey}`)
  const brain = await readBrain(root)
  const hub = (await readJson(path.join(root, 'Hub', '_hub.json'), {})) || {}
  const horizonEnd = addDays(today, 60)
  const meetings = expandMeetings(today, horizonEnd).filter(m => m.courseKey === courseKey)
  const cancelledId = id => !!brain.classes?.[id]?.cancel
  const nextClass = meetings.find(m => m.date >= today && !m.cancelled && !cancelledId(m.id)) || null
  const tests = testsAhead(courseKey, today)
  const termWeeks = weeks(info.term), curWeek = weekFor(info.term, today)?.n ?? null
  const deadlines = (hub.deadlines || []).filter(d => d.courseKey === courseKey && d.url)
  // the course's books by their authors (terms.mjs `textbook`: "Williamson, Macroeconomics …", "Bagieu, Layers … · Satrapi, …"):
  // a task that names one is read on paper, and needs no link
  const paperBooks = String(info.textbook || '').split(/\s+·\s+/).map(x => x.split(',')[0].trim()).filter(x => /^[A-Z][\p{L}-]{2,}$/u.test(x))

  const open = []
  for (const t of Object.values(brain.tasks)) {
    if (!t || t.withdrawn || t.courseKey !== courseKey || t.done) continue
    if (await tickedOnPage(root, t)) continue
    open.push(t)
  }

  const tasks = []
  for (const t of open) {
    const flags = [], flag = (kind, why, suggest) => flags.push(suggest ? { kind, why, suggest } : { kind, why })
    const weekN = weekNOf(courseKey, t.attach)
    const wk = termWeeks.find(w => w.n === weekN), when = t.due || t.attach?.class?.date || (wk ? addDays(wk.monday, 6) : null)
    const dIn = when ? daysTo(when, today) : null
    const past = t.attach?.class ? t.attach.class.date < today : weekN != null && curWeek != null && weekN < curWeek

    // the link
    const link = t.link || null
    if (!link) { if (!NO_LINK_OK.test(t.what) && !paperBooks.some(b => t.what.includes(b))) flag('link', 'no link, and its words do not say it is a paper book or his own work') }
    else if (/^https?:/i.test(link)) {
      if (/\/courses\/\d+\/?$/.test(link)) flag('link', 'links the course home page, not the thing itself')
    } else {
      if (!(await exists(path.join(root, link)))) flag('link', `not on disk: ${link}`)
      if (/\/Week [^/]+\/Problems\.md$/.test(link)) flag('link', "links a week's Problems page, not the set itself")
    }
    if ((t.graded || ['due', 'quiz', 'participation'].includes(t.kind)) && !/^https?:/i.test(link || '')) {
      const words = tokens(t.what), d = deadlines.find(x => [...tokens(x.title)].filter(w => words.has(w)).length >= 2)
      if (d) flag('link', `graded work with a Quercus deadline "${d.title}" — its own URL is ${d.url}`, JSON.stringify({ link: d.url }))
    }

    // the class or week
    if (t.attach?.class) {
      const { date, kind } = t.attach.class
      const m = expandMeetings(date, date).find(x => x.courseKey === courseKey && x.kind === kind)
      if (!m) flag('class', `${courseKey} has no ${kind} on ${date}`)
      else if (m.cancelled || cancelledId(m.id)) flag('class', `the ${kind} on ${date} is cancelled (${m.cancelled || brain.classes[m.id].cancel})`)
    } else if (weekN != null && !termWeeks.some(w => w.n === weekN)) flag('class', `week ${weekN} is not a week of the term`)

    // the level, against today's date
    const graded = !!(t.graded || ['due', 'quiz', 'participation'].includes(t.kind))
    // its test: among the near ones, the one its words name, else the soonest whose weeks hold its week (SPEC §20.100)
    const test = testOfTask({ weekN, words: [t.what, t.reason, link].filter(Boolean).join('\n') }, tests.filter(x => x.daysLeft >= 0 && x.daysLeft <= x.near))
    const by = test && !(weekN != null && test.weeks.includes(weekN)) ? 'is the test its words name' : `covers week ${weekN}`
    if (!past && dIn != null && dIn >= 0) {
      if (graded && dIn <= 1 && t.level !== 'crucial') flag('level', `marked and due ${dIn === 0 ? 'today' : 'tomorrow'} — step 6 says crucial`, 'crucial')
      else if (graded && dIn <= 3 && ['normal', 'optional'].includes(t.level)) flag('level', `marked and due in ${dIn} days — step 6 says important`, 'important')
      else if (nextClass && t.attach?.class && t.attach.class.date === nextClass.date && t.attach.class.kind === nextClass.kind && ['normal', 'optional'].includes(t.level) && t.kind !== 'bring') flag('level', `prepares ${courseKey}'s next class (${nextClass.kind} ${nextClass.date}) — step 6 says important`, 'important')
      if (t.level === 'crucial' && dIn > 3 && !(test && test.daysLeft <= 3)) flag('level', `crucial, but its day is ${dIn} days away`, 'important')
    }
    if (past) {
      if (['important', 'crucial'].includes(t.level) && !test) flag('level', `missed, and no test covering week ${weekN} is near (${tests.map(x => `${x.title.split(' · ')[0]} in ${x.daysLeft} d`).join(', ') || 'none dated'}) — the missed-task rule says normal`, 'normal')
      if (['normal', 'optional'].includes(t.level) && test) flag('level', `missed, and ${test.title.split(' · ')[0]} (in ${test.daysLeft} d) ${by} — the missed-task rule says important`, 'important')
    }

    // the minutes
    if (t.minutes == null) flag('minutes', 'no minutes: the day is built from them')
    else if (link && !/^https?:/i.test(link) && (t.kind === 'read' || /^(read|look through|go through|preview)\b/i.test(t.what))) {
      // Only when the page is the reading itself — a guide beside a printed book is not the book — and short enough texts
      // are left to judgment. Too few minutes is what overloads a day (Perloff 4.2–4.4: 13,400 words set at 60), so that
      // side is flagged from 1,500 words and a quarter short (60 against 90 must show); too many only when far out.
      const slides = /\/Lectures\//.test(link) || /\bslides?\b|\bdeck\b/i.test(t.what)
      const beside = /in print|print copy|paper|beside you|with the reading guide/i.test(t.what)
      // the part it names — slides 23–37, PDF pp. 17–29 — not the whole page, and nothing when that part cannot be counted (§20.123)
      const read = beside ? null : await wordsOfTask(root, link, t.what)
      if (read?.words) {
        const { words } = read, of = `${words.toLocaleString('en-US')} words${read.part ? ` in ${read.part}` : ''}`
        const wpm = slides ? SLIDES_WPM : READ_WPM, base = round5(words / wpm)
        if (words >= 1500 && t.minutes < base * 0.75) flag('minutes', `${t.minutes} min for ${of} — about ${base} at ${wpm} words a minute${slides ? ' (a deck)' : ''}`, String(base))
        else if (words >= 2500 && t.minutes > base * 3) flag('minutes', `${t.minutes} min for ${of} — more than three times the ${base} at ${wpm} words a minute`, String(base))
      }
    }

    tasks.push({ id: t.id, what: t.what, kind: t.kind || null, level: t.level, minutes: t.minutes ?? null, graded: !!t.graded, attach: t.attach, due: t.due || null, link, flags })
  }

  // two open tasks on one thing
  // Same slate page and words that overlap: a generic URL (webassign.net) or a forum's post and reply share a link rightly,
  // and so do the parts of a split task — slides 1–22 and 23–37, Part 1 §0–§2 and §5–§6 (SPEC §20.123) — and tasks for two
  // classes or two weeks, like the checkpoint quizzes on the one page that explains them (SPEC §20.130)
  const jaccard = (x, y) => { const a = tokens(x), b = tokens(y); const inter = [...a].filter(w => b.has(w)).length; return inter / (new Set([...a, ...b]).size || 1) }
  for (const a of tasks) {
    if (!a.link || /^https?:/i.test(a.link)) continue
    const same = tasks.filter(b => b !== a && b.link === a.link && jaccard(a.what, b.what) >= 0.4 && !otherTime(courseKey, a.attach, b.attach) && !apart(rangesOf(a.what), rangesOf(b.what)))
    if (same.length) a.flags.push({ kind: 'duplicate', why: `the same link as ${same.map(b => `${b.id} "${b.what.slice(0, 60)}"`).join(', ')} — one thing twice, or two parts of it?` })
  }

  // documents from last week to next week that do not say which class they are for: every page on a shelf, at any depth,
  // because a problem page sits two folders down (`Problems/Ch 6/`, SPEC §20.92)
  const documents = []
  const span = termWeeks.filter(w => curWeek != null && w.n >= curWeek - 1 && w.n <= curWeek + 1)
  const pagesUnder = async function* (rel) {
    for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory() && !/\.assets$/.test(e.name)) yield* pagesUnder(path.join(rel, e.name))
      else if (e.isFile() && e.name.endsWith('.md')) yield path.join(rel, e.name)
    }
  }
  for (const w of span) {
    const dir = path.join(root, courseKey, w.dir)
    for (const sub of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!sub.isDirectory() || /\.assets$/.test(sub.name) || sub.name === 'Notes') continue
      for await (const rel of pagesUnder(path.join(courseKey, w.dir, sub.name))) {
        const head = (await fs.readFile(path.join(root, rel), 'utf8').catch(() => '')).match(/^---\n([\s\S]*?)\n---/)?.[1] || ''
        if (!/^for:\s*"?(lecture|tutorial|both)"?/m.test(head)) documents.push({ page: rel, flags: [{ kind: 'for', why: 'no for: — it shows under no class on the week screen' }] })
      }
    }
  }

  return { courseKey, course: info.code, today, open: tasks.length, flagged: tasks.filter(t => t.flags.length).length, tasks, documents }
}
