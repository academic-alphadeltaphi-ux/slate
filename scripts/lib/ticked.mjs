// Hub/_ticked.json (SPEC §20.74): what he ticked in slate that no Plan page holds — a hand-in done on paper or on another
// site, a test sat, a practice set he is through with, a class's task whose Plan page the morning has not written yet.
// Written only by the app (server/routes/ticked.js); read by the plan pass (scripts/plan.mjs → src/plan.js buildPlan, which
// ticks a task's line once its page is written), the day agent (scripts/lib/day.mjs), the morning brief
// (scripts/lib/brief.mjs: a ticked hand-in is handed in, and gets no "(late)" task) and the screens (src/todo.js rowsFor).
import fs from 'node:fs/promises'
import path from 'node:path'

export const TICKED_JSON = root => path.join(root, 'Hub', '_ticked.json')
export const NOTE = 'What you ticked in Slate that has no box on a Plan page: hand-ins, tests, practice sets, and tasks whose Plan page is not written yet. Written by the app.'
const KEEP_DAYS = 120

// → { _note, version: 1, rows: { id: { at, title, courseKey, by, url, type } } }, empty when the file is missing or unreadable.
export async function readTicked(root) {
  try {
    const j = JSON.parse(await fs.readFile(TICKED_JSON(root), 'utf8'))
    if (j && typeof j.rows === 'object' && j.rows && !Array.isArray(j.rows)) return { _note: NOTE, version: 1, rows: j.rows }
  } catch { }
  return { _note: NOTE, version: 1, rows: {} }
}

// Two links to the same Quercus page: scheme and host in lower case, no query, no trailing slash.
export const sameUrl = (a, b) => { const n = u => { const m = /^(https?:\/\/[^/?#\s]+)([^?#\s]*)/i.exec(String(u || '').trim()); return m ? m[1].toLowerCase() + m[2].replace(/\/+$/, '') : null }; const x = n(a); return !!x && x === n(b) }

// The same document, less what is long gone: a tick whose day is more than four months back (a tick with no day is kept).
export function cleanTicked(doc, today) {
  const cut = new Date(today + 'T12:00:00'); cut.setDate(cut.getDate() - KEEP_DAYS)
  const before = cut.toISOString().slice(0, 10)
  const rows = {}
  for (const [id, r] of Object.entries(doc?.rows || {})) if (r && !(r.by && /^\d{4}-\d{2}-\d{2}$/.test(r.by) && r.by < before)) rows[id] = r
  return { _note: NOTE, version: 1, rows }
}
