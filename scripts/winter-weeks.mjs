#!/usr/bin/env node
// The winter's week folders, brought to the calendar in scripts/lib/terms.mjs (SPEC §21.18; the moving: lib/winter-weeks.mjs).
// `setup.mjs courses write` runs it — so an update and a carry-over do — and the morning check runs it again for a page that
// was open the first time. A notebook already on the calendar is left alone, however often it runs.
//   node scripts/winter-weeks.mjs [--dry-run] [--json] [--root /path] [--aside <folder>]
//   node scripts/winter-weeks.mjs --undo "<folder>" [--json]     the notebook as it was before the run that made <folder>
//   node scripts/winter-weeks.mjs --checked [--json]             the week numbers in courses.json were compared with the outlines
import path from 'node:path'
import { guardFlags } from './lib/argv.mjs'
import { notesRoot, REPO } from './lib/root.mjs'
import { alignWeeks, undoWeeks, RECORD } from './lib/winter-weeks.mjs'
import { readJson, writeAtomic } from './lib/problems.mjs'

guardFlags(['--dry-run', '--json', '--root', '--aside', '--undo', '--checked'], 'node scripts/winter-weeks.mjs [--dry-run] [--undo "<folder>"] [--checked] [--json] [--root /path]')
const args = process.argv.slice(2), opt = k => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined)
const ROOT = notesRoot(process.argv), DRY = args.includes('--dry-run')
const end = (obj, text) => process.stdout.write((args.includes('--json') ? JSON.stringify(obj) : text) + '\n', () => process.exit(obj.ok === false ? 1 : 0))

if (args.includes('--undo')) {
  const r = await undoWeeks(ROOT, path.resolve(opt('--undo') || ''))
  end(r, r.note || `The winter weeks are back as they were${r.left.length ? `; left where they are: ${r.left.join(', ')}` : ''}.`)
} else if (args.includes('--checked')) {
  const file = path.join(ROOT, RECORD), r = await readJson(file, null)
  if (r) await writeAtomic(file, JSON.stringify({ ...r, check: [] }, null, 2) + '\n')
  end({ ok: true }, r ? 'Noted: the winter week numbers are checked.' : 'There was nothing to check.')
} else {
  const aside = path.resolve(opt('--aside') || path.join(REPO, 'setup-downloads', `winter-weeks-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`))
  const r = await alignWeeks(ROOT, { aside, dry: DRY })
  end({ ok: true, ...r, dry: DRY }, !r.changed ? 'The winter weeks are on the calendar already: nothing to do.'
    : [...r.courses.map(c => `${c.course}: ${c.weeks.map(([a, b]) => `${a} → ${b}`).join(', ')}`), ...r.kept.map(([a, b]) => `kept both: ${a} is now ${b}`), ...r.left.map(l => `left for the next run: ${l.page} (${l.why})`), DRY ? 'Dry run, nothing written.' : `Everything replaced or set aside is in ${aside}.`].join('\n'))
}
