// The winter's week folders follow their Monday (SPEC §21.18). The first releases started Winter 2027 on Mon Jan 4; classes
// start on Mon Jan 11, so a notebook made by them holds a week that never meets and every winter week one number too high.
// The release that corrected the calendar only added the folders it did not find, so an updated notebook held both
// numberings. alignWeeks() brings any mix of the two to the calendar scripts/lib/terms.mjs has now:
//   - a folder is matched by the Monday in its name, never by its number: `Week 15 (Jan 11)` becomes `Week 14 (Jan 11)`,
//     and where both exist the old one is merged into the new one, page by page;
//   - what sits in a week that is not in the calendar any more (Jan 4) goes to the week that now holds that day, or the
//     term's first; an untouched scaffold page goes nowhere, it is set aside;
//   - two pages of one name are both kept: the one that moves takes " (2)";
//   - whatever names an old week by its path follows: links in pages, every record in Hub/, a task's week, a review flag's.
// Nothing is deleted. What leaves the notebook is moved to `aside`, beside a copy of every file this rewrote and a journal of
// what was done, each line written before the step it tells. So a run may stop anywhere — a lid, a kill, a file that cannot be
// written — and the next one goes on from the journal (Hub/_winter-weeks.json, `pending`), and undoWeeks() can go back from
// there too. A page that cannot move now stays where it is and is reported; the next run takes it, because a half-done
// notebook is just another mix of the two numberings.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { COURSES, TERMS, weeks } from './terms.mjs'
import { parsePage, joinPage } from '../../server/format.js'
import { readJson, writeAtomic, sha1, looksGenerated } from './problems.mjs'
import { followTitle, followSyncDoc, linkName, PARTS } from './move.mjs'
import { acquireLock } from './brain.mjs'
import { weekOf } from './review.mjs'
import { expandMeetings, addDays } from '../../src/calendar.js'
import { parsePlanBlock } from '../../src/plan.js'
import { REAL_WIN } from './platform.mjs'

// What the morning reads to say it once; while `pending` is there, a run is not finished.
export const RECORD = 'Hub/_winter-weeks.json'
export const JOURNAL = 'journal.ndjson'
const WINTER = TERMS.WINTER
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LABEL = /^Week (\d+) \(([A-Z][a-z]{2}) (\d{1,2})\)$/, SUFFIX = /(\.md|\.blocks\.json|\.assets)$/
const SCAFFOLD_HEADING = /^# Week \d+ · [A-Z][a-z]{2} \d{1,2} – [A-Z][a-z]{2} \d{1,2}$/
const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '_slate.json'])
const json = v => JSON.stringify(v, null, 2) + '\n'
const base = p => path.posix.basename(p), dirOf = p => path.posix.dirname(p)
const statOf = p => fs.lstat(p).catch(() => null)   // a link that leads nowhere is there all the same
const exists = async p => !!(await statOf(p))
const names = dir => fs.readdir(dir).catch(() => [])
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v)
const shortOf = iso => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8))}`
const LOCKED = ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']
// Windows refuses to rename what OneDrive, Defender or a PDF reader holds open for a moment: tried again for ~1.5 s, as writeAtomic does.
async function rename(a, b) {
  for (let i = 0; ; i++) {
    try { return await fs.rename(a, b) }
    catch (e) { if (!REAL_WIN || i >= 5 || !LOCKED.includes(e.code)) throw e; await new Promise(r => setTimeout(r, 50 * 2 ** i)) }
  }
}
const why = e => (LOCKED.includes(e.code) ? 'open in another program' : e.code === 'ENAMETOOLONG' ? 'its name is too long here' : e.message)
const EDITED = 'edited a moment ago, so it may be open in the app'
// `name (2)`, cut where a name no longer fits once `.blocks.json` and a temporary file's own letters are added
const numbered = (name, i) => { const end = ` (${i})`; let b = [...name]; while (Buffer.byteLength(b.join('') + end) > 225) b.pop(); return b.join('').trimEnd() + end }

// ---- what is out of place ------------------------------------------------------------------------------------------------
// The winter weeks on disk that the calendar does not have, each with the week its day falls in now.
export async function staleWeeks(root) {
  const out = []
  for (const [course, info] of Object.entries(COURSES)) {
    const now = weeks(info.term).filter(w => w.term === WINTER.name); if (!now.length) continue
    const labels = new Set((await names(path.join(root, course, WINTER.name))).map(n => n.replace(SUFFIX, '')).filter(l => LABEL.test(l)))
    for (const label of labels) {
      if (now.some(w => w.label === label)) continue
      const [, n, mon, d] = LABEL.exec(label), m = MONTHS.indexOf(mon); if (m < 0) continue
      const monday = `${WINTER.start.slice(0, 4)}-${String(m + 1).padStart(2, '0')}-${d.padStart(2, '0')}`
      const to = [...now].reverse().find(w => w.monday <= monday) || now[0]
      out.push({ course, label, n: Number(n), monday, span: `${shortOf(monday)} – ${shortOf(addDays(monday, 6))}`, to: { label: to.label, n: to.n, span: to.span }, gone: to.monday !== monday, dir: `${course}/${WINTER.name}` })
    }
  }
  // the week that is gone last, so what it holds is added to a week that is already whole
  return out.sort((a, b) => a.course.localeCompare(b.course) || Number(a.gone) - Number(b.gone) || a.monday.localeCompare(b.monday))
}

// ---- a run and its journal ---------------------------------------------------------------------------------------------------
class Run {
  constructor(root, aside, { dry = false, recentMs = Number(process.env.SLATE_MOVE_RECENT_MS ?? 10_000) } = {}) {
    Object.assign(this, { root, aside, dry, recentMs, first: null, open: null, last: null, undone: false, did: 0, moves: [], groups: [], drops: [], files: new Map(), made: [], named: [], untitled: new Map(), tasks: [], marked: false, beside: new Set(), left: [] })
  }
  abs(rel) { return path.join(this.root, rel) }
  apply(o) {
    this.last = o
    if (o.op === 'start') this.first = o
    else if (o.op === 'try') this.open = o
    else if (o.op === 'did') {
      this.open = null; if (!o.parts.length) return
      this.groups.push(o)
      for (const s of o.parts) {
        const f = o.from + s, t = o.to + s; this.moves.push([f, t])
        for (const [k, v] of [...this.files]) if (k === f || (s === '' && k.startsWith(f + '/'))) { this.files.delete(k); this.files.set(t + k.slice(f.length), v) }
      }
      if (o.named) { this.named.push([o.from, o.to]); this.untitled.set(o.to, o.from) }
      if (o.back) { this.named = this.named.filter(([, t]) => t !== o.from); this.untitled.delete(o.from) }
    }
    else if (o.op === 'titled') this.untitled.delete(o.to)
    else if (o.op === 'drop') this.drops.push(o)
    else if (o.op === 'rewrite') { if (o.beside) this.beside.add(o.beside); const f = this.files.get(o.now); this.files.set(o.now, { was: f ? f.was : o.was, shas: [...(f?.shas || []), o.sha] }) }   // every text this run gave it: a kill may leave the one before the last
    else if (o.op === 'made') this.made.push(o.dir)
    else if (o.op === 'tasks') { this.tasks.push(...o.list); this.marked = true }
    else if (o.op === 'beside') for (const p of o.pages) this.beside.add(p)
    else if (o.op === 'undone') this.undone = true
  }
  // One line before the step it tells. The first line of a run is preceded by `begin`: a run that finds nothing to do leaves nothing behind.
  async log(o) {
    if (!this.dry && this.begin) { const b = this.begin; this.begin = null; await b() }
    if (!this.dry) await fs.appendFile(path.join(this.aside, JOURNAL), JSON.stringify(o) + '\n')
    this.apply(o); if (!['start', 'undone'].includes(o.op)) this.did++
  }
  async load() {
    const text = await fs.readFile(path.join(this.aside, JOURNAL), 'utf8').catch(() => null); if (text === null) return false
    if (text && !text.endsWith('\n')) await fs.appendFile(path.join(this.aside, JOURNAL), '\n')   // cut in the middle of a line: that step was not begun
    for (const l of text.split('\n')) { let o = null; try { o = JSON.parse(l) } catch { continue } this.apply(o) }
    return !!this.first
  }
  // The step the last line tells, finished: a page's parts that had not moved yet, a page set aside, a title, a half-written file.
  async settle() {
    const o = this.last
    if (this.open) {
      const done = []
      for (const s of this.open.parts) { const f = this.abs(this.open.from + s), t = this.abs(this.open.to + s); if (await exists(f) && !(await exists(t))) await rename(f, t); if (await exists(t)) done.push(s) }
      await this.log({ ...this.open, op: 'did', parts: done })
    }
    if (o?.op === 'drop' && await exists(this.abs(o.now))) await fs.rm(this.abs(o.now), { recursive: true, force: true })
    if (o?.op === 'rewrite') { await this.sweep(o.now); if (o.beside && sha1(await fs.readFile(this.abs(o.now), 'utf8').catch(() => '')) !== o.sha) this.beside.delete(o.beside) }
    for (const [to, from] of [...this.untitled]) await this.title(from, to).catch(e => this.left.push({ page: to, why: why(e) }))
  }
  async sweep(rel) { for (const n of await names(this.abs(dirOf(rel)))) if (n.startsWith(`.tmp-${base(rel)}-`)) await fs.rm(this.abs(`${dirOf(rel)}/${n}`), { force: true }) }
  // A file's first copy, under the name it had at the start; whole or not at all.
  async keep(rel, was) {
    const to = path.join(this.aside, 'before', was); if (this.dry || await exists(to)) return
    const tmp = path.join(this.aside, `.tmp-${crypto.randomBytes(4).toString('hex')}`)
    await fs.mkdir(path.dirname(to), { recursive: true }); await fs.cp(this.abs(rel), tmp, { recursive: true, verbatimSymlinks: true }); await rename(tmp, to)
  }
  async parts(rel) {
    const out = []
    for (const s of PARTS) { const l = await statOf(this.abs(rel + s)), st = l?.isSymbolicLink() ? (await fs.stat(this.abs(rel + s)).catch(() => null)) || l : l; if (st && (s === '' || s === '.assets' ? st.isDirectory() : !st.isDirectory())) out.push(s) }
    return out
  }
  // A page's parts to their new name, all or none.
  async shift(from, to, parts, extra = {}) {
    const step = { from, to, parts, ...extra }
    await this.log({ op: 'try', ...step }); if (this.dry) return this.log({ op: 'did', ...step })
    const done = []
    try { await fs.mkdir(path.dirname(this.abs(to)), { recursive: true }); for (const s of parts) { await rename(this.abs(from + s), this.abs(to + s)); done.push(s) } }
    catch (e) { const stuck = []; for (const s of done.reverse()) await rename(this.abs(to + s), this.abs(from + s)).catch(() => stuck.push(s)); await this.log({ op: 'did', ...step, parts: stuck }); throw e }
    await this.log({ op: 'did', ...step })
  }
  // Out of the notebook, into `aside`, under the name it had at the start: a page moved here a moment ago goes back there.
  async drop(rel, parts) { for (const s of parts) { const was = this.before(rel + s); if (this.begin) await this.log({ op: 'note' }); await this.keep(rel + s, was); await this.log({ op: 'drop', was, now: rel + s }); if (!this.dry) await fs.rm(this.abs(rel + s), { recursive: true, force: true }) } }
  // A file's new text, its first copy kept and its date unchanged: Home lists what was edited last, and nobody edited this.
  async rewrite(rel, text, extra = {}) {
    const st = await statOf(this.abs(rel)); if (this.begin) await this.log({ op: 'note' })
    const was = this.files.has(rel) ? this.files.get(rel).was : st ? this.before(rel) : null
    if (was) await this.keep(rel, was)
    await this.log({ op: 'rewrite', now: rel, was, sha: sha1(text), ...extra }); if (this.dry) return
    try { await writeAtomic(this.abs(rel), text) } catch (e) { await this.sweep(rel); if (e.code !== 'ENAMETOOLONG') throw e; await fs.writeFile(this.abs(rel), text) }   // a name with no room for a temporary one
    if (st) await fs.utimes(this.abs(rel), st.atime, st.mtime).catch(() => { })
  }
  // What inside a renamed page names the page (lib/move.mjs followTitle): its files, its heading.
  async title(from, to) {
    if (this.dry) return this.log({ op: 'titled', to })
    const own = (await this.parts(to)).filter(s => s === '.md' || s === '.blocks.json')
    for (const s of own) { await this.sweep(to + s); await this.keep(to + s, this.files.get(to + s)?.was ?? this.before(to + s)) }
    await followTitle(this.root, from + '.md', to + '.md')
    for (const s of own) await this.log({ op: 'rewrite', now: to + s, was: this.before(to + s), sha: sha1(await fs.readFile(this.abs(to + s), 'utf8')) })
    await this.log({ op: 'titled', to })
  }
  before(rel) { for (const [a, b] of [...this.moves].reverse()) { if (rel === b) rel = a; else if (rel.startsWith(b + '/')) rel = a + rel.slice(b.length) } return rel }
  after(rel) { for (const [a, b] of this.moves) { if (rel === a) rel = b; else if (rel.startsWith(a + '/')) rel = b + rel.slice(a.length) } return rel }
}

// An untouched scaffold page: frontmatter of the scaffold's, no words (or only the heading add-course.mjs gave the week), nothing on it.
async function blank(c, rel, parts) {
  if (parts.includes('.assets') && (await names(c.abs(rel + '.assets'))).some(n => !JUNK.has(n))) return false
  if (parts.includes('.blocks.json')) { const l = await readJson(c.abs(rel + '.blocks.json'), null); if (!l || !Array.isArray(l.elements ?? []) || (l.elements || []).length) return false }
  if (!parts.includes('.md')) return true
  const text = await fs.readFile(c.abs(rel + '.md'), 'utf8').catch(() => null); if (text === null) return false
  const p = parsePage(text)
  if (Object.keys(p.frontmatter || {}).some(k => k !== 'created' && k !== 'kind')) return false
  const body = p.blocks.map(b => b.md).join('\n').trim()
  return !body || SCAFFOLD_HEADING.test(body)
}
// A Plan page nobody wrote on: its header and every line are what the plan pass wrote last, unticked. The pass writes it again.
async function plainPlan(c, rel, parts) {
  if (!rel.endsWith('/Plan') || parts.some(s => s !== '.md') || !parts.length) return false
  const reg = c.plan?.pages?.[c.before(rel + '.md')], blocks = parsePage(await fs.readFile(c.abs(rel + '.md'), 'utf8')).blocks
  if (!reg?.headerHash || blocks.length !== 2 || sha1(blocks[0].md) !== reg.headerHash || blocks[1].id !== reg.blockId) return false
  const p = parsePlanBlock(blocks[1].md)
  return p.intro.filter(l => l.trim()).length <= 1 && p.groups.every(g => g.tasks.every(t => !t.done && (reg.generated?.[g.key] || []).includes(t.key))
    && p.lines.slice(g.start + 1, g.end).every((l, i) => !l.trim() || g.tasks.some(t => t.line === g.start + 1 + i)))
}
const sameFile = async (a, b) => { const [x, y] = await Promise.all([a, b].map(p => fs.readFile(p).catch(() => null))); return !!x && !!y && x.equals(y) }
async function samePage(c, a, b, parts) {
  if (!parts.includes('.md') || !(await sameFile(c.abs(a + '.md'), c.abs(b + '.md')))) return false
  if ((await exists(c.abs(a + '.blocks.json'))) !== (await exists(c.abs(b + '.blocks.json')))) return false
  if (parts.includes('.blocks.json') && !(await sameFile(c.abs(a + '.blocks.json'), c.abs(b + '.blocks.json')))) return false
  const [x, y] = [await names(c.abs(a + '.assets')), await names(c.abs(b + '.assets'))].map(l => l.filter(n => !JUNK.has(n)).sort())
  if (x.join('\n') !== y.join('\n')) return false
  for (const n of x) if (!(await sameFile(c.abs(`${a}.assets/${n}`), c.abs(`${b}.assets/${n}`)))) return false
  return true
}
// A page typed in or drawn on in the last seconds is open in the app: moving it under the editor blanks the sheet, and the
// next keystroke writes it again at the old path (lib/move.mjs has the same rule).
async function recent(c, rel) { const st = c.recentMs > 0 && await statOf(c.abs(rel)); return !!st && Date.now() - st.mtimeMs < c.recentMs && Date.now() >= st.mtimeMs }
async function justEdited(c, rel, parts) {
  if (c.recentMs <= 0) return false
  for (const s of parts) {
    if (s === '.md' || s === '.blocks.json') { if (await recent(c, rel + s)) return true }
    else if (s === '') for (const p of await pagesUnder(c.root, rel)) if (await recent(c, p)) return true
  }
  return false
}

// One page (its text, its ink, its files, its subpages) to its new name, merged with the page already there.
//   gone: from the week that has no Monday now; week: the week's own page and folder; only: these parts and no others (the undo)
async function movePage(c, from, to, { gone = false, week = false, only = PARTS } = {}) {
  const a = (await c.parts(from)).filter(s => only.includes(s)), b = await c.parts(to)
  if (!a.length) return
  const own = a.filter(s => s !== ''), there = b.filter(s => s !== ''), alone = !a.includes('') && !b.includes('') ? { alone: true } : {}   // no subpages on either side: any there later is this page's
  if (await justEdited(c, from, week ? own : a)) { c.left.push({ page: from, why: EDITED }); if (!week) return; own.length = 0 }
  if (gone && own.length && await plainPlan(c, from, own)) { await c.drop(from, own); own.length = 0 }
  if (own.length) {
    if (!there.length) { if (gone && !a.includes('') && await blank(c, from, own)) await c.drop(from, own); else await c.shift(from, to, own, alone) }
    else if (await blank(c, from, own) || await plainPlan(c, from, own) || await samePage(c, from, to, own)) await c.drop(from, own)
    else if (await blank(c, to, there)) {
      if (await justEdited(c, to, there)) { c.left.push({ page: from, why: 'the page that has its place is open in the app' }); if (!week) return }
      else { await c.drop(to, there); await c.shift(from, to, own, alone) }
    } else {
      // both hold something: both stay. A week's own page goes into its week, under the name it had.
      let free = null
      for (let i = 2; !free; i++) { const t = week ? `${to}/From ${base(from)}${i > 2 ? ` (${i - 1})` : ''}` : `${dirOf(to)}/${numbered(base(to), i)}`; if (!(await c.parts(t)).length) free = t }
      await c.shift(from, free, own, { named: true, ...(a.includes('') ? {} : { alone: true }) })
      try { await c.title(from, free) }
      catch (e) {
        // its files and its heading still say the old name, which here is the other page's: back where it was, as it was
        for (const s of own) if (s === '.md' || s === '.blocks.json') await fs.copyFile(path.join(c.aside, 'before', c.before(free + s)), c.abs(free + s)).catch(() => { })
        await c.shift(free, from, own, { back: true }); throw e
      }
    }
  }
  if (!a.includes('')) return
  // the folder in one move where nothing is in the way; a folder Windows will not let go goes page by page, so only what is open stays
  if (!b.includes('') && !gone && !(week && await justEdited(c, from, ['']))) {
    try { await c.shift(from, to, ['']); if (week) await c.log({ op: 'made', dir: to }); return } catch (e) { if (!LOCKED.includes(e.code)) throw e }
  }
  if (week && !b.includes('')) await c.log({ op: 'made', dir: to })
  await moveFolder(c, from, to, { gone })
}
async function moveFolder(c, from, to, { gone }) {
  const all = await fs.readdir(c.abs(from), { withFileTypes: true }), groups = new Set(), loose = []
  for (const e of all) { if (JUNK.has(e.name)) continue; if (e.isDirectory() || SUFFIX.test(e.name)) groups.add(e.name.replace(SUFFIX, '')); else loose.push(e.name) }
  for (const g of [...groups].sort()) { try { await movePage(c, `${from}/${g}`, `${to}/${g}`, { gone }) } catch (e) { c.left.push({ page: `${from}/${g}`, why: why(e) }) } }
  for (const n of loose) { try { await moveLoose(c, `${from}/${n}`, to) } catch (e) { c.left.push({ page: `${from}/${n}`, why: why(e) }) } }
  // the order of the folder that is left, then what came in
  const taken = new Map(c.named.filter(([f]) => dirOf(f) === from).map(([f, t]) => [base(f), base(t)]))
  const old = await readJson(c.abs(`${from}/_slate.json`), null), meta = await readJson(c.abs(`${to}/_slate.json`), null)
  if (old) {
    const order = [...new Set([...(meta?.order || []), ...(old.order || []).map(n => taken.get(n) || n)])]
    if (!meta || order.join('\n') !== (meta.order || []).join('\n')) await c.rewrite(`${to}/_slate.json`, json({ ...old, ...(meta || {}), order }))
  }
  if (c.dry) return
  if ((await names(c.abs(from))).every(n => JUNK.has(n))) { for (const n of await names(c.abs(from))) await c.drop(`${from}/${n}`, ['']); await fs.rmdir(c.abs(from)).catch(e => c.left.push({ page: from, why: why(e) })) }
}
// A file that is no page (dropped into the folder in Finder): under its own name, or numbered before its extension.
async function moveLoose(c, from, dir) {
  const n = base(from), ext = path.posix.extname(n), name = n.slice(0, n.length - ext.length)
  let t = `${dir}/${n}`; for (let i = 2; await exists(c.abs(t)); i++) t = `${dir}/${numbered(name, i)}${ext}`
  await c.shift(from, t, [''], { loose: true })
}

// ---- what names a week -----------------------------------------------------------------------------------------------------
async function pagesUnder(root, rel, out = []) {
  for (const e of await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.') || e.name.endsWith('.assets')) continue
    const p = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) await pagesUnder(root, p, out); else if (e.isFile() && /\.(md|blocks\.json)$/.test(e.name)) out.push(p)
  }
  return out
}
const hubFiles = async root => (await names(path.join(root, 'Hub'))).filter(n => /^_[\w-]+\.json$/.test(n) && !['_courses.json', base(RECORD)].includes(n)).map(n => `Hub/${n}`)
// How a path is spelled inside a link: as it is, or percent-encoded in one of the ways a page may hold.
const SPELL = [s => s, s => s.replace(/ /g, '%20'), s => s.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29'), s => s.split('/').map(encodeURIComponent).join('/'), s => s.split('/').map(encodeURIComponent).join('/').replace(/\(/g, '%28').replace(/\)/g, '%29'), encodeURI, s => encodeURI(s).replace(/\(/g, '%28').replace(/\)/g, '%29')]
const CUT = '\\.md|\\.blocks\\.json|\\.assets'
const BAR = '\\\\?\\|'   // a wikilink's bar, or the escaped one of a table
// Where a week's name counts as one: where a path begins, or after a slash, inside something that is a link. In a sentence, in
// code, in a web address or a path outside the notebook it is somebody's words. linkAt gives what stands between the opening
// of the link and the name, or null.
//   page: Markdown; layout: a .blocks.json, whose texts are his; data: a record of the Hub, where the name may stand alone
function linkAt(kind, pre) {
  if (kind === 'layout') return /"(?:src|href|link|page|path)"\s*:\s*"([^"]*)$/.exec(pre)?.[1] ?? null
  const w = pre.lastIndexOf('[['), d = pre.lastIndexOf(']('), wiki = w > d && !/\]\]|\|/.test(pre.slice(w)) ? pre.slice(w + 2) : null
  if (kind === 'data') return wiki ?? pre.slice(pre.lastIndexOf('→ ') < 0 ? 0 : pre.lastIndexOf('→ ') + 2)
  if (wiki !== null) return wiki
  const s = d < 0 ? null : pre.slice(d + 2).trimStart()
  if (s !== null) { let open = 0; if (s.startsWith('<') ? !s.includes('>') : [...s].every(ch => (open += ch === '(' ? 1 : ch === ')' ? -1 : 0) >= 0)) return s.replace(/^</, '') }
  return (/\b(?:src|href)=(?:"([^"]*)|'([^']*))$/.exec(pre) || /^[\s>]*\[[^\]]+\]:\s*<?([^>]*)$/.exec(pre) || /^[A-Za-z]\w*: "([^"]*)$/.exec(pre))?.slice(1).find(x => x !== undefined) ?? null
}
// …of the notebook: no address, no path from the disk's root, and one that climbs lands in a course again.
const decoded = s => { try { return decodeURI(s) } catch { return s } }
const inside = (s, rel) => !/^([a-z][a-z\d+.-]*:|\/|~)/i.test(s) && !/:\/\/\S*$/.test(s) && (!rel || !s.startsWith('../') || !!COURSES[path.posix.join(dirOf(rel), decoded(s)).split('/')[0]])
const starts = (s, rel) => s !== null && (s === '' || /(\/|%2F)$/.test(s)) && inside(s, rel)
const POST = { page: new RegExp(`^(/|%2F|${CUT}|\\]\\]|${BAR}|#|\\)|>|")`), layout: new RegExp(`^(/|%2F|${CUT}|")`), data: new RegExp(`^($|/|%2F|${CUT}|\\]\\]|${BAR}|#|\\)|"| · | → )`) }
// A page's text with `f` applied to what is not code: a fenced block, or a span between backticks.
// A fence nobody closed ends with its block, and a line that opens with ``` and closes it again is a span.
const CODE = /^ {0,3}(`{3,})[^`\n]*\n[\s\S]*?(?:^ {0,3}\1`*[ \t]*$|$(?![\s\S]))|^ {0,3}(~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2~*[ \t]*$|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\3(?!`)/gm
const outsideCode = (text, f) => text.split(/(?=^<!-- slate:block )/m).map(t => { let out = '', at = 0; for (const m of t.matchAll(CODE)) { out += f(t.slice(at, m.index)) + m[0]; at = m.index + m[0].length } return out + f(t.slice(at)) }).join('')
// follower(map, pairs, open) → (text, kind, course) → the text with every week and every renamed page under its new name.
//   map: the weeks that are gone from the disk; pairs: [from, to, folder] of pages that took another name (or, of a week with a
//   page left behind, that moved alone); open: names of weeks still on the disk in some course, which nothing follows without
//   knowing its course.
function follower(map, pairs, open) {
  const to = new Map(map.map(w => [`${w.course}\n${w.label}`, w.to.label])), any = new Map(map.filter(w => !open.has(w.label)).map(w => [w.label, w.to.label])), tails = new Map()
  for (const [f, t, folder] of pairs) {
    const [course, , label, ...rest] = f.split('/'); if (!rest.length) continue   // the week's own page: a link to it means the week
    const k = `${course}\n${label}`; if (!tails.has(k)) tails.set(k, [])
    tails.get(k).push({ tail: '/' + rest.join('/'), to: t.split('/').slice(2).join('/'), folder })
  }
  for (const l of tails.values()) l.sort((a, b) => b.tail.length - a.tail.length)
  const labels = new Set([...any.keys(), ...[...to.keys(), ...tails.keys()].map(k => k.split('\n')[1])]); if (!labels.size) return s => s
  const re = new RegExp([...new Set([...labels].flatMap(l => SPELL.map(f => f(l))))].sort((a, b) => b.length - a.length).map(escRe).join('|'), 'g')
  const plain = new Map([...labels].flatMap(l => SPELL.map(f => [f(l), l])))
  const courseBefore = pre => Object.keys(COURSES).find(k => SPELL.some(f => pre.endsWith(f(`${k}/${WINTER.name}/`)) || pre.endsWith(f(`${k}/${WINTER.name}`) + '%2F')))
  return (s, kind, course = null, rel = null) => {   // rel: the page the text is in
    let out = '', at = 0
    for (const m of s.matchAll(re)) {
      if (m.index < at) continue
      const pre = s.slice(Math.max(kind === 'data' ? 0 : s.lastIndexOf('\n', m.index - 1) + 1, m.index - 2000), m.index), post = s.slice(m.index + m[0].length); if (!POST[kind].test(post) || !starts(linkAt(kind, pre), rel)) continue
      const label = plain.get(m[0]), c = courseBefore(pre) || course, k = `${c}\n${label}`
      let hit = null
      for (const e of (c && tails.get(k)) || []) { for (const f of m[0] === label ? SPELL.slice(0, 1) : SPELL.slice(1)) {   // the rest of the path is spelled as its week is
        const t = f(e.tail); if (post.startsWith(t) && new RegExp(`^($|${e.folder ? '/|%2F|' : ''}${CUT}|\\]\\]|${BAR}|#|"|\\)|>)`).test(post.slice(t.length))) { hit = [t.length, f(e.to)]; break } } if (hit) break }
      if (!hit) { const l = c ? to.get(k) : any.get(label); if (!l) continue; hit = [0, SPELL.find(f => f(label) === m[0])(l)] }
      out += s.slice(at, m.index) + hit[1]; at = m.index + m[0].length + hit[0]
    }
    return out + s.slice(at)
  }
}
// In a page that moved, a link that names no week — `[[Slides]]`, `[s](Lectures/Slides.md)` — meant the page beside it. When
// that one took another name, the link takes it too, and goes on reading as it did.
//   near: titles the page's own folder had a page of, which kept its name: `[[Notes]]` there means that one
function besideLinks(text, origin, pairs, near) {
  const week = origin.split('/').slice(0, 3).join('/').replace(SUFFIX, '') + '/', wiki = new Map(), dest = new Map()
  for (const [f, t, folder] of [...pairs].sort((a, b) => Number(dirOf(b[0]) === dirOf(origin)) - Number(dirOf(a[0]) === dirOf(origin)))) {
    if (folder || !f.startsWith(week) || base(f) === base(t)) continue
    const dir = dirOf(f).slice(week.length), rel = path.posix.relative(dirOf(origin), f), next = rel.slice(0, rel.length - base(f).length) + base(t)
    for (const d of new Set([...(near.has(base(f)) ? [] : ['']), ...(dir ? [dir + '/'] : [])])) if (!wiki.has(d + base(f))) wiki.set(d + base(f), d + base(t))
    for (const g of SPELL) if (!dest.has(g(rel))) dest.set(g(rel), { plain: linkName(next), as: g(next) })
  }
  if (!dest.size) return text
  text = text.replace(new RegExp(`\\[\\[([^\\]|#\\n\\\\]+)(?=\\]\\]|${BAR}|#)`, 'g'), (m, name, at, all) => !wiki.has(name) ? m : `[[${wiki.get(name)}` + (all.startsWith(']]', at + m.length) ? `${/^\s*\|/.test(all.slice(all.lastIndexOf('\n', at) + 1, at)) ? '\\|' : '|'}${name}` : ''))   // in a table the bar is escaped
  return text.replace(new RegExp(`(\\]\\(\\s*<?)(\\./)?(${[...dest.keys()].sort((a, b) => b.length - a.length).map(escRe).join('|')})(?=\\.md)`, 'g'), (m, open, dot = '', name) => open + dot + (open.endsWith('<') ? dest.get(name).as : dest.get(name).plain))
}
// A record's strings and its keys, each read in the course its record names. Two keys that become one: the entry of the page
// that has the place now, else both together.
function walk(v, f, came, course = null) {
  if (typeof v === 'string') return f(v, 'data', course)
  if (Array.isArray(v)) return v.map(x => walk(x, f, came, course))
  if (!isObj(v)) return v
  const named = [v.courseKey, v.course, String(v.page || v.path || '').split('/')[0]].find(x => COURSES[x]); if (named) course = named
  const out = {}, moved = []
  for (const [k, x] of Object.entries(v)) { const n = f(k, 'data', course), y = walk(x, f, came, COURSES[k] ? k : course); if (n === k) out[k] = y; else moved.push([k, n, y]) }
  for (const [k, n, y] of moved) out[n] = !(n in out) || came(n, k) ? y : SUFFIX.test(n) || !isObj(y) || !isObj(out[n]) ? out[n] : { ...y, ...out[n] }
  return out
}

// The pages' links and the Hub's records, file by file: one that cannot be written now is returned, and holds up no other.
//   map: the weeks whose name is gone; pairs, open: see follower; hooks: { brain(doc), skip: files to leave as they are }
//   earlier: pages that took another name in a run before this one
async function follow(c, map, pairs, open, { brain = () => { }, skip = new Set(), earlier = [] } = {}) {
  const named = pairs.filter(p => !p[2]), past = earlier.filter(([f]) => !pairs.some(([x]) => x === f)), seen = []
  const held = [], to = follower(map, [...pairs, ...past], open)
  const each = async (rel, make) => {
    if (skip.has(rel)) return
    try {
      const text = await fs.readFile(c.abs(rel), 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e }); if (text === null) return
      const extra = {}, next = await make(text, extra); if (next === null || next === text) { if (extra.beside) seen.push(extra.beside); return }
      if (!rel.startsWith('Hub/_') && await recent(c, rel)) { held.push({ page: rel, why: EDITED }); return }
      await c.rewrite(rel, next, extra)
    } catch (e) { held.push({ page: rel, why: why(e) }) }
  }
  const heads = new Map(map.map(w => [`${w.dir}/${w.to.label}.md`, []])); for (const w of map) heads.get(`${w.dir}/${w.to.label}.md`).push(w)
  const reg = await readJson(c.abs('Hub/_problems.json'), null), hashes = new Map()
  for (const top of [...Object.keys(COURSES), 'Hub']) for (const rel of await pagesUnder(c.root, top)) await each(rel, async (text, extra) => {
    const md = rel.endsWith('.md'), at = COURSES[top] ? top : null; if (!md) return text.includes('Week') ? to(text, 'layout', at) : text
    let next = text.includes('Week') ? outsideCode(text, s => to(s, 'page', at, rel)) : text
    // once for each page that moved: what he writes in it afterwards means the page he sees
    const origin = c.before(rel); if (origin !== rel && !c.beside.has(origin)) {
      extra.beside = origin; const all = [...named, ...past], near = new Set()
      for (const n of new Set(all.map(([f]) => base(f)))) { const own = `${dirOf(origin)}/${n}.md`, now = c.after(own); if (base(now) === `${n}.md` && c.before(now) === own && await exists(c.abs(now))) near.add(n) }
      next = outsideCode(next, s => besideLinks(s, origin, all, near))
    }
    // the week's own heading: its number, never the words he added after it
    for (const w of heads.get(rel) || []) next = next.replace(new RegExp(`^# Week ${w.n} · ${escRe(w.span)}(?!\\d)`, 'm'), () => `# Week ${w.to.n} · ${w.to.span}`)
    // a Problems page's line under its title, while the header is still the script's
    const w = base(rel) === 'Problems.md' && map.find(w => rel === `${w.dir}/${w.to.label}/Problems.md` && origin === `${w.dir}/${w.label}/Problems.md`)
    if (w) {
      const page = parsePage(next), head = page.blocks[0], e = reg?.pages?.[origin] || reg?.pages?.[rel], swap = (a, b) => head.md.replace(new RegExp(`^_${escRe(a)} · `, 'm'), () => `_${b} · `)
      if (head && head.id === null) {
        const old = swap(w.to.label, w.label), now = swap(w.label, w.to.label)
        if (old !== now && (e && 'headerHash' in e ? e.headerHash === sha1(old) : looksGenerated(old))) { hashes.set(rel, sha1(now)); if (now !== head.md) next = joinPage({ frontmatterRaw: page.frontmatterRaw, blocks: [{ id: null, md: now }, ...page.blocks.slice(1)] }) }
      }
    }
    return next
  })
  if (seen.length && !c.begin) await c.log({ op: 'beside', pages: seen })
  for (const rel of await hubFiles(c.root)) await each(rel, async text => {
    let doc = null; try { doc = JSON.parse(text) } catch { return null }
    const was = JSON.stringify(doc)
    if (rel === 'Hub/_sync-state.json') followSyncDoc(doc, named.map(([f, t]) => ({ from: f + '.md', to: t + '.md' })))   // the sync knows a page by its title and section
    let next = walk(doc, to, (n, k) => c.before(n) === k)
    if (rel === 'Hub/_brain.json') await brain(next)
    if (rel === 'Hub/_review.json') next = flagsFollow(next, JSON.parse(was), map)
    if (rel === 'Hub/_problems.json' && next.pages) for (const [p, h] of hashes) next.pages[p] = { ...(next.pages[p] || {}), headerHash: h }
    return JSON.stringify(next) === was ? text : json(next)
  })
  return held
}
// A task belongs to a class (a date) or to a week (a number). A number written under the old calendar is one too high; a
// class of the week that never meets is the same class a week later, or that first week where there is none. Said in the brain
// itself, in the same write, so no later run lowers a number again.
function tasksFollow(brain, map, since) {
  const changed = []; brain.winter = WINTER.start
  for (const t of Object.values(brain.tasks || {})) {
    const mine = map.filter(s => s.course === t?.courseKey); if (!mine.length || !t.attach) continue
    const cls = t.attach.class, gone = cls && mine.find(s => s.gone && s.monday <= cls.date && cls.date <= addDays(s.monday, 6)), before = { attach: t.attach, what: t.what }
    if (gone) {
      const date = addDays(cls.date, 7), on = expandMeetings(date, date).some(m => m.courseKey === t.courseKey && m.kind === cls.kind)
      t.attach = on ? { class: { ...cls, date } } : { week: gone.to.n }
      if (on && typeof t.what === 'string') t.what = t.what.replace(new RegExp(`\\b(Jan|January) ${Number(cls.date.slice(8))}\\b`), (m, mon) => `${mon} ${Number(date.slice(8))}`)   // "Prepare for the lecture of Jan 5"
    } else if (Number.isInteger(t.attach.week)) {
      const old = mine.find(s => s.n === t.attach.week)
      if (old && !(since?.[t.courseKey] && new Date(t.at) >= new Date(since[t.courseKey]))) t.attach = { week: old.to.n }
    }
    if (JSON.stringify(t.attach) !== JSON.stringify(before.attach)) changed.push({ id: t.id, before, after: { attach: t.attach, what: t.what } })
  }
  return changed
}
// Hub/_review.json is keyed by the week's number and says its name: the name decides.
function flagsFollow(next, was, map) {
  const courses = {}
  for (const [course, flagged] of Object.entries(next.courses || {})) {
    courses[course] = {}
    for (const [n, e] of Object.entries(flagged || {})) {
      const s = map.find(x => x.course === course && x.label === was.courses?.[course]?.[n]?.week), at = s ? String(s.to.n) : n, have = courses[course][at]
      if (!have) { courses[course][at] = e; continue }
      const a = weekOf(have, at), b = weekOf(e, at)   // two weeks that are one now: every topic, once
      courses[course][at] = { week: a.week, topics: [...a.topics, ...b.topics.filter(t => !a.topics.some(x => x.topic === t.topic))] }
    }
  }
  return { ...next, courses }
}
// The term folder's order: the calendar's weeks, then whatever else it listed; a week with a page left behind stays last.
async function orderWeeks(c, map, list) {
  const held = []
  for (const dir of new Set(map.map(w => w.dir))) {
    const rel = `${dir}/_slate.json`, meta = (await readJson(c.abs(rel), null)) || {}, gone = map.filter(w => w.dir === dir).map(w => w.label), now = await list(dir)
    const order = [...new Set([...now, ...(meta.order || []).filter(l => !gone.includes(l) || now.includes(l))])]
    if (order.join('\n') !== (meta.order || []).join('\n')) try { await c.rewrite(rel, json({ ...meta, order })) } catch (e) { held.push({ page: rel, why: why(e) }) }
  }
  return held
}
const weeksOnDisk = async (c, dir) => [...new Set((await names(c.abs(dir))).map(n => n.replace(SUFFIX, '')).filter(l => LABEL.test(l)))]

// ---- the two entry points ------------------------------------------------------------------------------------------------
// → { changed, courses: [{ course, weeks: [[from, to]] }], pages, kept: [[from, to]], left: [{ page, why }], aside }
export async function alignWeeks(root, { aside, dry = false, recentMs } = {}) {
  const none = { changed: false, courses: [], pages: 0, kept: [], left: [], aside: null }, readRecord = () => readJson(path.join(root, RECORD), null)
  if (!(await staleWeeks(root)).length && !(await readRecord())?.pending) return none
  const release = dry ? null : await acquireLock(root)
  try {
    const rec = await readRecord(), stale = await staleWeeks(root), pend = dry ? null : rec?.pending; if (!stale.length && !pend) return none
    let c = new Run(root, pend?.aside || aside, { dry, ...(recentMs === undefined ? {} : { recentMs }) })
    if (!dry) await c.sweep(RECORD)
    if (pend && await c.load()) await c.settle()
    else {
      c = new Run(root, aside, { dry, recentMs: c.recentMs })
      // when a course's new folders were made: a week number written after that is already the new one
      const since = {}
      for (const s of stale) { const text = await fs.readFile(c.abs(`${s.dir}/${s.to.label}.md`), 'utf8').catch(() => null), at = text && parsePage(text).frontmatter?.created; if (at && !(new Date(at) >= new Date(since[s.course]))) since[s.course] = at }
      const first = { op: 'start', at: new Date().toISOString(), weeks: [...(pend?.weeks || []), ...stale], since, record: rec }; c.apply(first)
      c.begin = async () => { await fs.mkdir(path.join(aside, 'before'), { recursive: true }); await fs.appendFile(path.join(aside, JOURNAL), JSON.stringify(first) + '\n'); await writeAtomic(c.abs(RECORD), json({ ...(rec || {}), at: rec?.at || first.at, starts: WINTER.start, pending: { aside, weeks: first.weeks } })) }
    }
    c.plan = await readJson(c.abs('Hub/_plan-state.json'), null)
    const all = [...c.first.weeks, ...stale.filter(s => !c.first.weeks.some(w => w.dir === s.dir && w.label === s.label))], before = c.did, settled = c.left.length
    for (const s of stale) { try { await movePage(c, `${s.dir}/${s.label}`, `${s.dir}/${s.to.label}`, { gone: s.gone, week: true }) } catch (e) { c.left.push({ page: `${s.dir}/${s.label}`, why: why(e) }) } }
    // a week whose name is gone is followed by its name; of one with a page left behind, only the pages that moved are
    const still = new Set(dry ? [] : (await staleWeeks(root)).map(s => `${s.dir}/${s.label}`)), done = all.filter(s => !still.has(`${s.dir}/${s.label}`))
    const partly = [...still].map(p => p + '/'), pairs = [...c.named, ...c.moves.filter(([f, t]) => partly.some(p => f.startsWith(p)) && !/\.(blocks\.json|assets)$/.test(f) && !c.named.some(([a]) => a === f.replace(SUFFIX, ''))).map(([f, t]) => [f.replace(SUFFIX, ''), t.replace(SUFFIX, ''), !f.endsWith('.md')])]
    const held = await follow(c, done, pairs, new Set([...still].map(base)), { earlier: (rec?.kept || []).map(p => p.map(x => x.replace(SUFFIX, ''))),
      brain: async doc => { if (doc.winter !== WINTER.start) await c.log({ op: 'tasks', list: tasksFollow(doc, all, c.first.since) }) } })   // the line before the write: an undo needs the list
    held.push(...await orderWeeks(c, all, async dir => { const now = weeks(COURSES[dir.split('/')[0]].term).filter(w => w.term === WINTER.name).map(w => w.label); return [...now, ...[...still].filter(p => dirOf(p) === dir).map(base)] }))
    const kept = c.named.map(([f, t]) => [f + '.md', t + '.md']), left = [...c.left, ...held], changed = c.did > before || (!!pend && !held.length)
    if (!dry && (changed || JSON.stringify(rec?.left || []) !== JSON.stringify(left))) {
      const { pending, ...r } = (await readRecord()) || {}
      await writeAtomic(c.abs(RECORD), json({ ...r, at: r.at || new Date().toISOString(), starts: WINTER.start, kept: [...(rec?.kept || []).filter(k => !kept.some(x => x[1] === k[1])), ...kept], left, told: changed ? false : r.told ?? false, ...(held.length || c.untitled.size || c.left.length < settled ? { pending: { aside: c.aside, weeks: all } } : {}) }))
    }
    return { changed, courses: [...new Set(all.map(s => s.course))].map(course => ({ course, weeks: all.filter(s => s.course === course).map(s => [s.label, s.to.label]) })), pages: c.groups.length, kept, left, aside: changed ? c.aside : null }
  } finally { if (release) await release() }
}

// The notebook as it was before the run that left `aside`, with what was written since. The moves go back one by one, last
// first, by the same rules they were made with: a page written again at its old name keeps it, and the one that comes back stands
// beside it. A file nobody touched since gets its copy back byte for byte; one that changed keeps the change, and only the
// names of its weeks go back.
export async function undoWeeks(root, aside) {
  const c = new Run(root, aside, { recentMs: 0 })
  if (!(await c.load())) return { ok: false, note: `no ${JOURNAL} in ${aside}` }
  if (c.undone) return { ok: true, note: 'already undone', left: [] }
  const release = await acquireLock(root)
  try {
    await c.sweep(RECORD); await c.settle()
    const u = new Run(root, path.join(aside, 'undo'), { recentMs: 0 }); await fs.mkdir(u.aside, { recursive: true })
    if (await u.load()) await u.settle(); else await u.log({ op: 'start', at: new Date().toISOString(), weeks: [] })
    const read = rel => fs.readFile(u.abs(rel), 'utf8').catch(() => null), files = [...c.files], untouched = new Set()
    for (const [now, f] of files) { const t = await read(u.after(now)); if (t !== null && f.shas.includes(sha1(t))) untouched.add(now) }
    for (const g of [...c.groups].reverse()) {
      const did = u.groups.some(x => x.from === g.to && x.parts.some(s => g.parts.includes(s))) || g.parts.every(s => u.drops.some(d => d.now === g.to + s))   // by an undo that was cut short
      const own = g.parts.some(s => s !== ''), at = u.after(g.to)
      try {
        if (g.loose && did) continue
        if (g.loose) { if (await exists(u.abs(at)) && at === g.to) { if (await exists(u.abs(g.from))) await moveLoose(u, at, dirOf(g.from)); else await u.shift(at, g.from, [''], { loose: true }) } continue }
        // a page goes back whole, with the ink and the files it got since
        if (!did) await movePage(u, g.to, g.from, { only: own ? PARTS.filter(s => s !== '' || g.parts.includes('') || g.alone) : g.parts, week: LABEL.test(base(g.from)) && dirOf(g.from).endsWith(`/${WINTER.name}`) })
        const back = u.after(g.to + '.md').replace(/\.md$/, '')
        if (own && back === g.from && base(back) !== base(g.to) && await exists(u.abs(back + '.md'))) { for (const x of ['.md', '.blocks.json']) await u.sweep(back + x); await followTitle(root, g.to + '.md', back + '.md') }
      } catch (e) { u.left.push({ page: g.to, why: why(e) }) }
    }
    // what was written since in a week folder the run made goes back with its week
    const made = c.first.weeks.filter(w => c.made.includes(`${w.dir}/${w.to.label}`) && !w.gone)
    for (const w of made) try { await movePage(u, `${w.dir}/${w.to.label}`, `${w.dir}/${w.label}`, { week: true }) } catch (e) { u.left.push({ page: `${w.dir}/${w.to.label}`, why: why(e) }) }
    for (const d of c.drops) { const copy = path.join(aside, 'before', d.was); if (!(await exists(u.abs(d.was))) && await exists(copy)) { await fs.mkdir(path.dirname(u.abs(d.was)), { recursive: true }); await fs.cp(copy, u.abs(d.was), { recursive: true, verbatimSymlinks: true }) } }
    const as = new Set()
    for (const [now, f] of files) {
      const cur = u.after(now)
      if (f.was === null) { if (untouched.has(now)) await fs.rm(u.abs(cur), { force: true }); continue }
      const copy = path.join(aside, 'before', f.was); if (cur !== f.was || !(await exists(u.abs(cur))) || !(await exists(copy))) continue
      if (untouched.has(now)) { const st = await fs.stat(copy); await fs.copyFile(copy, u.abs(cur)); await fs.utimes(u.abs(cur), st.atime, st.mtime).catch(() => { }); as.add(cur) }
      else if (await sameFile(copy, u.abs(cur))) as.add(cur)
    }
    // everything else says the old names again: what changed since, and what was written since
    const back = made.map(w => ({ ...w, label: w.to.label, n: w.to.n, span: w.to.span, gone: false, to: { label: w.label, n: w.n, span: w.span } })), backs = new Set(back.map(w => `${w.dir}/${w.label}/`))
    const pairs = [...u.named, ...u.moves.filter(([f, t]) => !/\.(blocks\.json|assets)$/.test(f) && (base(f) !== base(t) || ![...backs].some(p => f.startsWith(p))) && !u.named.some(([a]) => a === f.replace(SUFFIX, ''))).map(([f, t]) => [f.replace(SUFFIX, ''), t.replace(SUFFIX, ''), !f.endsWith('.md')])]
    const held = await follow(u, back, pairs, new Set(), { skip: as, brain: doc => {
      if (c.marked) delete doc.winter   // the run before this one may have been the one that lowered them
      for (const t of Object.values(doc.tasks || {})) {
        const m = c.tasks.find(x => x.id === t.id)
        if (m) { if (JSON.stringify(t.attach) === JSON.stringify(m.after.attach)) { t.attach = m.before.attach; if (t.what === m.after.what) t.what = m.before.what } continue }
        const w = Number.isInteger(t.attach?.week) && new Date(t.at) >= new Date(c.first.at) && back.find(w => w.course === t.courseKey && w.n === t.attach.week); if (w) t.attach = { week: w.to.n }
      }
    } })
    for (const w of new Set(c.first.weeks.map(w => w.dir))) if (!as.has(`${w}/_slate.json`) && await exists(u.abs(`${w}/_slate.json`)) && !untouched.has(`${w}/_slate.json`)) held.push(...await orderWeeks(u, back.filter(b => b.dir === w), dir => weeksOnDisk(u, dir).then(l => l.sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5))))))
    if (c.first.record) await writeAtomic(c.abs(RECORD), json(c.first.record)); else await fs.rm(c.abs(RECORD), { force: true })
    await c.log({ op: 'undone', at: new Date().toISOString() })
    return { ok: true, moved: c.groups.length, left: [...u.left, ...held].map(l => l.page) }
  } finally { await release() }
}
