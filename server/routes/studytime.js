// Study time (SPEC §20.81): his Latent sessions, Hub/_study-time.json (scripts/lib/studytime.mjs). Mounted only where the
// edition has it (the student's).
//   GET /api/study-time                         → { sessions: [ … oldest first ], totals, courses: { key: { code, color, weeks } },
//                                                   goalWeekS, planned: { date: { courseKey: minutes } }, lastPickup }
//   PUT /api/study-time { id, course?, week?, ok? } → the same, after his answer: a course (code or key) and a week, or
//                                                   ok to keep the guess. Settles the session as his (never guessed over).
//   PUT /api/study-time { goalHours }              → the same, with his weekly goal changed from the screen
import { readStudy, writeStudy, setSession, setGoal, assign, totals, goalOf, weeksOf, STUDY_JSON } from '../../scripts/lib/studytime.mjs'
import { COURSES, weeks } from '../../scripts/lib/terms.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'

export function register(app, ctx) {
  const { ROOT, wrap, HttpError, store } = ctx
  // each course's code and pigment, and the folder of every week a session sits in — what the screen links to
  const view = doc => {
    const sessions = Object.values(doc.sessions).sort((a, b) => a.start.localeCompare(b.start))
    const courses = {}
    for (const [k, c] of Object.entries(COURSES)) {
      const ws = weeks(c.term), used = new Set(sessions.filter(s => s.courseKey === k).flatMap(weeksOf))
      courses[k] = { code: c.code, color: c.color || null, weeks: Object.fromEntries(ws.filter(w => used.has(w.n)).map(w => [w.n, { path: `${k}/${w.dir}`, span: w.span }])) }
    }
    return { sessions, totals: totals(doc), lastPickup: doc.lastPickup, courses, goalWeekS: goalOf(doc), planned: {} }
  }
  // what Slate's day plan gave each course, per day (Hub/_day-log.json, minutes), for the Day view's Plan vs Latent
  const withPlan = async v => {
    try { const log = JSON.parse(await fs.readFile(path.join(ROOT, 'Hub', '_day-log.json'), 'utf8')).days || {}; for (const [d, x] of Object.entries(log)) if (x?.planned) v.planned[d] = x.planned } catch { }
    return v
  }
  app.get('/api/study-time', wrap(async (req, res) => { res.json(await withPlan(view(await readStudy(ROOT)))) }))
  app.put('/api/study-time', wrap(async (req, res) => {
    const { id, course = null, week = null, ok = false, goalHours } = req.body || {}
    const goal = goalHours !== undefined && id === undefined
    if (!goal && (typeof id !== 'string' || !id.startsWith('latent-'))) throw new HttpError(400, 'id or goalHours required')
    const doc = await store.withFileLock(STUDY_JSON(ROOT), async () => {
      const cur = await readStudy(ROOT)
      try { if (goal) setGoal(cur, goalHours); else setSession(cur, id, { course, week, ok: !!ok }) } catch (e) { throw new HttpError(400, e.message) }
      let dayPlan = {}
      try { dayPlan = JSON.parse(await fs.readFile(path.join(ROOT, 'Hub', '_day.json'), 'utf8')).days || {} } catch { }
      assign(cur, { dayPlan })
      await writeStudy(ROOT, cur)
      return cur
    })
    res.json(await withPlan(view(doc)))
  }))
}
