// Undoing what a release did to the winter weeks (SPEC §21.18), for the two roads that go back to older code: update.mjs
// --rollback and setup.mjs adopt --undo. Every run of winter-weeks.mjs left a folder in setup-downloads/; the ones made
// since the update (or the carry-over) are undone newest first, because a morning may have moved a page the update found
// open. The course file goes back too, unless it was edited since. Called before the old code returns: the old code has no undo.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const sha = p => crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')
// → null, or why it could not be done (nothing after the failing step was touched)
export function winterBack(repo, since) {
  const aside = path.join(repo, 'setup-downloads'), stampOf = d => { const m = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})$/.exec(d); return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}` : '' }
  const mine = fs.existsSync(aside) ? fs.readdirSync(aside).filter(d => d.startsWith('winter-weeks-') && stampOf(d) >= String(since).slice(0, 19)).sort().reverse() : []
  for (const d of mine) {
    const dir = path.join(aside, d)
    if (fs.existsSync(path.join(dir, 'journal.ndjson'))) {
      const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'winter-weeks.mjs'), '--undo', dir, '--json'], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 16 << 20 })
      if (r.status !== 0) return `The winter weeks could not be put back: ${String(r.stderr || r.stdout || r.error?.message).trim().split('\n').slice(-2).join(' ')}`
    }
    const was = path.join(dir, 'courses.json'), after = path.join(dir, 'courses-after.json'), here = path.join(repo, 'courses.json')
    if (fs.existsSync(was) && fs.existsSync(after) && fs.existsSync(here) && sha(after) === sha(here)) fs.copyFileSync(was, here)
    fs.renameSync(dir, dir + '-rolled-back')
  }
  return null
}
