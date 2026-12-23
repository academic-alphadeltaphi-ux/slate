import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { toggleTask } from './plan/PlanBits.jsx'
import { toggleMyTask } from './MyTasks.jsx'
import { onPage } from '../todo.js'

// Every row ticks, and the tick shows at once (SPEC §20.74). Where it is kept depends on the row: a class's or a week's
// task on its Plan page; your own task in your task list; everything else — a hand-in done on paper or on another site, a
// test sat, a practice set, a task whose Plan page the morning has not written yet — in Hub/_ticked.json, which the
// screens, the day agent, the plan pass and the morning brief all read. Before this a test or a paper hand-in had no box
// at all, a task whose page was not written yet took the click and kept nothing, and both sat under Missed every day.

// ---- one shared copy of GET /api/ticked ------------------------------------------------------------------------------
const store = { rows: null, promise: null, subs: new Set(), unsub: null }
const emit = () => { for (const f of [...store.subs]) f(store.rows) }
export function loadTicked() {
  if (store.promise) return store.promise
  store.promise = api.ticked().then(d => { store.rows = d?.rows || {} }).catch(() => { store.rows ||= {} }).finally(() => { store.promise = null; emit() })
  return store.promise
}
// useTicked() → { <row id>: { at, title, courseKey, by, url, type } } (null until read). A write from elsewhere (a Claude
// session, another window) arrives as an event and is read again.
export function useTicked() {
  const [rows, setRows] = useState(store.rows)
  useEffect(() => {
    store.subs.add(setRows)
    if (!store.unsub) store.unsub = api.events(ev => { if (ev.path === 'Hub/_ticked.json') loadTicked() })
    loadTicked()
    return () => { store.subs.delete(setRows); if (!store.subs.size && store.unsub) { store.unsub(); store.unsub = null } }
  }, [])
  return rows
}

// tickAny(row, to?) → true when the tick took. `to`: true ticks, false takes it back, left out flips the row. A row on a
// Plan page whose line cannot be found any more (the page was rewritten under it) is kept in the file instead, so a
// click is never lost. The file's copy changes before the write is sent, so the row moves the moment it is clicked.
export async function tickAny(r, to = null) {
  if (!r) return false
  const want = to === null ? !r.done : !!to
  if (r.type === 'mine') return !!(await toggleMyTask(r.raw, want).catch(() => false))
  if (onPage(r) && await toggleTask(r.meeting, r.task, want).catch(() => false)) return true
  const prev = store.rows || {}, row = { title: r.title || null, courseKey: r.courseKey || null, by: r.by || null, url: r.url || null, type: r.type || null }
  const next = { ...prev }
  if (want) next[r.id] = { at: new Date().toISOString(), ...row }
  else { delete next[r.id]; if (r.url) for (const [k, x] of Object.entries(next)) if (x?.url === r.url) delete next[k] }
  store.rows = next; emit()
  try { const d = await api.tick(r.id, want, row); store.rows = d?.rows || next; emit(); return true }
  catch { store.rows = prev; emit(); return false }
}

// tickTask(meeting, task, to?) — the same for one line of a class sheet, which holds the plan's tasks and not rows.
export const tickTask = (m, t, to = null) => tickAny({ id: `${m.id}|${t.key}`, type: 'prep', task: t, meeting: m, done: !!t.done, title: t.text, courseKey: m.courseKey || null, by: m.date || null }, to)
