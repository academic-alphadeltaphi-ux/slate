// What he ticked that no Plan page holds (SPEC §20.74): the one writer of Hub/_ticked.json (scripts/lib/ticked.mjs).
//   GET /api/ticked                      → { rows: { <row id>: { at, title, courseKey, by, url, type } } }
//   PUT /api/ticked { id, done, row? }   → the same, as it now stands
//     id: the row's own id (src/todo.js) — a hand-in, a test, a practice set, or a class's task whose Plan page is not
//     written yet; done: true ticks it, false takes the tick back; row: { title, courseKey, by, url, type } kept beside
//     the tick, so the morning brief can match a hand-in by its Quercus URL (scripts/lib/brief.mjs) and a person reading
//     the file can tell what each line was.
// A Plan page's own box is still ticked through PUT /api/page; this file is for the rows that have no box. Entries whose
// day is more than four months gone are dropped on the next write.
import { TICKED_JSON, readTicked, cleanTicked, sameUrl } from '../../scripts/lib/ticked.mjs'
import { torontoToday } from '../../src/toronto.js'

export function register(app, ctx) {
  const { ROOT, wrap, HttpError, store } = ctx
  app.get('/api/ticked', wrap(async (req, res) => { res.json(await readTicked(ROOT)) }))
  app.put('/api/ticked', wrap(async (req, res) => {
    const id = req.body?.id, done = req.body?.done
    if (typeof id !== 'string' || !id || id.length > 600) throw new HttpError(400, 'id required')
    if (typeof done !== 'boolean') throw new HttpError(400, 'done must be true or false')
    const file = TICKED_JSON(ROOT)
    const doc = await store.withFileLock(file, async () => {
      const cur = await readTicked(ROOT)
      const r = req.body?.row || {}
      if (done) cur.rows[id] = { at: new Date().toISOString(), title: str(r.title), courseKey: str(r.courseKey), by: str(r.by), url: str(r.url), type: str(r.type) }
      // taking a tick back takes it back under the hand-in's link too: a row is read as ticked by either (src/todo.js tickedIn)
      else { delete cur.rows[id]; if (r.url) for (const [k, x] of Object.entries(cur.rows)) if (sameUrl(x?.url, r.url)) delete cur.rows[k] }
      const next = cleanTicked(cur, torontoToday())   // a tick's day is Toronto's, as the rows' `by` is (SPEC §20.76)
      await store.atomicWrite(file, JSON.stringify(next, null, 2) + '\n')
      return next
    })
    res.json(doc)
  }))
}
const str = v => (typeof v === 'string' && v ? v.slice(0, 400) : null)
