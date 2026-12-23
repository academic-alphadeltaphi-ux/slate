// Text of a PDF, one string per page, extracted in Node with pdfjs-dist's legacy build and cached beside the
// file as `<name>.pdf.txt` keyed by the PDF's mtime and size. SPEC.md §10, §20.6. Pure helpers, no index
// state: server/doc-index.js and scripts/pdf-text.mjs (and the ask group's context builder) share this one extractor.
//
// Cache format (the first line is the key; `[page N]` blocks follow, one per page, empty pages included so the
// numbering stays aligned with the PDF; a failed extraction records `pages=0 error=…` so a broken file is not
// retried every boot — a changed mtime or size retries it, and so does OCR for `OCR unavailable`, SPEC §20.131):
//   [slate pdf-text v2 mtime=1757374560000 size=743825 pages=16 ocr=vision]
//   [page 1]
//   Chapter 1: Introduction
//   …
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { atomicWrite } from './fs.js'

export const CACHE_VERSION = 2   // v2 adds the `ocr=` field and the quality gate below
export const cachePath = absPdf => absPdf + '.txt'                       // "ECO208 Chapter 1.pdf.txt", beside the PDF
export const isCache = name => /\.pdf\.txt$/i.test(name)
const HEADER = /^\[slate pdf-text v(\d+) mtime=(\d+) size=(\d+) pages=(\d+)(?: ocr=([\w-]+))?(?: error=(.*))?\]$/
const PAGE = /^\[page (\d+)\]$/

// Where a page's document really is. `src` is relative to the page's folder and normally starts with the page's own
// `<Title>.assets/`; a raw src that does not exist is retried percent-decoded, and one whose `.assets` folder is gone is
// looked up in the page's current `.assets` folder — after `POST /api/rename` the folder moves with the page but the
// sidecar's `src` strings still name the old title. Returns the absolute path inside ROOT, or null.
export async function assetPath(root, pageDir, pageBase, src) {
  const inside = a => a.startsWith(root + '/') || a.startsWith(root + '\\')
  const rel = String(src || '')
  const cands = [rel, safeDecode(rel)]
  const m = /^[^/]+\.assets\/(.+)$/.exec(safeDecode(rel))
  if (m && pageBase) cands.push(`${pageBase}.assets/${m[1]}`)
  for (const c of cands) {
    if (!c) continue
    const abs = path.resolve(pageDir, c)
    if (inside(abs) && (await fs.stat(abs).catch(() => null))) return abs
  }
  return null
}
const safeDecode = s => { try { return decodeURIComponent(s) } catch { return s } }

let lib = null
// Loaded on first use, never at boot: the legacy build is what Node needs (verified 6.3.289 / Node 24: a 6-page
// deck in ~60 ms after the ~350 ms first import).
const pdfjs = () => (lib ||= import('pdfjs-dist/legacy/build/pdf.mjs'))

// NFC, runs of spaces/tabs/nbsp collapsed, lines trimmed, three or more blank lines collapsed to one.
export const normalize = s => String(s || '').normalize('NFC').replace(/[ \t ]+/g, ' ').split('\n').map(l => l.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim()

export function serialize({ mtime, size, pages, error = null, ocr = null }) {
  const err = error ? ' error=' + String(error).replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  return `[slate pdf-text v${CACHE_VERSION} mtime=${mtime} size=${size} pages=${pages.length}${ocr ? ` ocr=${ocr}` : ''}${err}]\n` + pages.map((t, i) => `[page ${i + 1}]\n${t}\n`).join('\n')
}
// null when the text is not one of our caches (missing, foreign, hand-edited header).
export function parse(text) {
  const lines = String(text || '').split('\n')
  const h = HEADER.exec(lines[0] || '')
  if (!h) return null
  const pages = []
  let cur = null
  for (const l of lines.slice(1)) { const m = PAGE.exec(l); if (m) { cur = []; pages.push(cur) } else if (cur) cur.push(l) }
  return { version: +h[1], mtime: +h[2], size: +h[3], ocr: h[5] || null, error: h[6] || null, pages: pages.map(ls => ls.join('\n').trim()) }
}

// The words of every page, in reading order as pdf.js sees them. Yields to the event loop between pages so a
// request never waits for a whole deck; `timeoutMs` destroys the task if a pathological file drags on.
export async function extract(absPdf, { timeoutMs = 60000 } = {}) {
  const { getDocument } = await pdfjs()
  const data = new Uint8Array(await fs.readFile(absPdf))
  const task = getDocument({ data, disableFontFace: true, isEvalSupported: false, verbosity: 0 })
  const timer = setTimeout(() => task.destroy().catch(() => { }), timeoutMs)
  try {
    const doc = await task.promise, pages = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), tc = await page.getTextContent()
      let s = ''
      for (const it of tc.items) { if (it.str) s += it.str; if (it.hasEOL) s += '\n' }
      pages.push(normalize(s))
      page.cleanup()
      await new Promise(r => setImmediate(r))
    }
    return pages
  } finally { clearTimeout(timer); await task.destroy().catch(() => { }) }
}

// ---- the quality gate ---------------------------------------------------------------------------
// A PDF can carry a text layer that is present, non-empty, and complete nonsense. FCS298's assigned chapter is
// one: a clean scan whose every page claims a single Helvetica/WinAnsi font and decodes to line noise. pdfjs
// extracts it without complaint, so the cache, the search index and the brain all read garbage and nothing says
// so. `wordish` is the share of non-space characters that sit inside a run of two or more letters — near zero
// for symbol soup, high for prose. Measured over FCS298's 15 sidecars on 2026-09-18: the broken chapter scores
// 0.487, the next-worst *good* file 0.838, the rest 0.846-0.954. 0.65 sits in that empty band.
export const WORDISH_MIN = 0.65
// A stack of images — a scan with no text layer, screenshots merged into a PDF (ECO208's Williamson, 2026-10-07) —
// extracts as pages with no words at all. `wordish` calls that "too little to judge", which is right for one cover page
// and wrong for thirty-four empty ones: two pages or more averaging under 40 characters each go to OCR too.
const denseLen = t => String(t || '').replace(/\s/g, '').length
export const imageOnly = pages => Array.isArray(pages) && pages.length >= 2 && denseLen(pages.join('')) < 40 * pages.length
export function wordish(text) {
  const t = String(text || '')
  const dense = t.replace(/\s/g, '').length
  if (dense < 200) return 1                       // too little text to judge; a cover page is not a failure
  let inWords = 0
  for (const m of t.matchAll(/[A-Za-z]{2,}/g)) inWords += m[0].length
  return inWords / dense
}

const readable = pages => wordish(pages.join('\n')) >= WORDISH_MIN && !imageOnly(pages)
// What a cache is worth, of the parsed file or of the one about to be written (SPEC §20.131).
const MISSING = 'OCR unavailable'                 // the machine that wrote it has no OCR; every other error is about the file
const OCR_SAID = /\bOCR (?:found|did|failed)\b/   // OCR ran, and this is what it concluded
const hasWords = c => !c.error && (!!c.ocr || readable(c.pages))
const wantsOcr = c => (c.error ? c.error.includes(MISSING) : !hasWords(c))
const noWords = c => !hasWords(c) && !OCR_SAID.test(c.error || '')

const run = promisify(execFile)
// fileURLToPath, not URL.pathname: this repo lives under "Claude OS" and pathname keeps the %20.
const OCR_PY = () => path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'ocr-pdf.py')
const OCR_VENV = () => process.env.SLATE_OCR_PYTHON || path.join(os.homedir(), '.local/share/slate/venv/bin/python')

// macOS Vision OCR of every page, used only when the embedded layer fails the gate. ~1s/page, so this is never
// on a request path — see the `ocr` option on textFor. → string[] | null (null when the toolchain is absent) | PAUSED.
// `until` (ms): stop after the page being read at that moment (SPEC §20.133). The pages read so far wait in the system's
// temporary folder under `key` (this PDF, this version), and the next call goes on from there. `graceMs`: what the page being
// read then may still take before the OCR is stopped. A stop says little about the file, since the timer counts the hours a
// closed Mac slept: it is tried again at the next calls, and the third stop in a row with no page read is the file's.
const PAUSED = Symbol('paused')
export async function ocrExtract(absPdf, { timeoutMs = 600000, until = null, key = '', graceMs = 120000 } = {}) {
  const part = until === null ? null : path.join(os.tmpdir(), 'slate-ocr', createHash('sha1').update(`${absPdf}\n${key}`).digest('hex') + '.json')
  const before = part ? await fs.readFile(part, 'utf8').then(JSON.parse).catch(() => null) : null, done = Array.isArray(before?.pages) ? before.pages : []
  const wait = async o => { await fs.mkdir(path.dirname(part), { recursive: true }).then(() => fs.writeFile(part, JSON.stringify(o), { mode: 0o600 })).catch(() => { }); return PAUSED }
  const left = part ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0
  const limits = part ? ['--pages', `${done.length + 1}-99999`, '--seconds', String(left)] : []
  try {
    const { stdout } = await run(OCR_VENV(), [OCR_PY(), absPdf, ...limits], { timeout: part ? left * 1000 + graceMs : timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true })
    const out = JSON.parse(stdout)
    if (out.error || !Array.isArray(out.pages)) return null
    const pages = [...done, ...out.pages.map(p => normalize(p.text || ''))]
    if (part && pages.length < (out.total ?? pages.length)) return wait({ pages })
    if (part) await fs.rm(part, { force: true })
    return pages
  } catch (e) {
    if (part && e.killed && (before?.stops || 0) < 2) return wait({ pages: done, stops: (before?.stops || 0) + 1 })
    // no venv, no Vision, a timeout: the embedded text stands and the header says why. A SIGTERM that is not our timeout's is
    // the session ending: nothing was learnt about the file.
    return e.signal === 'SIGTERM' && !e.killed ? PAUSED : null
  }
}

// Can this machine OCR at all? The same imports ocr-pdf.py needs, once per process: a python without Vision (the Linux
// server may have one) is a machine without OCR. Asked only when a cache or a failed OCR raises the question.
const ready = new Map()
export function ocrReady(py = OCR_VENV()) {
  if (!ready.has(py)) ready.set(py, run(py, ['-c', 'import fitz, Vision, Quartz'], { timeout: 60000, windowsHide: true }).then(() => true, () => false))
  return ready.get(py)
}

// Cached text, or extract + write. `write:false` for a dry run. Never throws on a bad PDF: returns `error` and
// (when writing) records it in the cache header so the file is not retried on every boot. `force` ignores a
// valid cache. Result: { pages: string[], cached: bool, error: string|null, mtime, size, ocr, quality }.
// `until` (ms): a PDF that would still need reading then is left as it is, `paused: true` and an error saying so.
export async function textFor(absPdf, { write = true, force = false, ocr = false, until = null } = {}) {
  const st = await fs.stat(absPdf), mtime = Math.round(st.mtimeMs), size = st.size
  const parsed = parse(await fs.readFile(cachePath(absPdf), 'utf8').catch(() => '')), c = parsed?.version === CACHE_VERSION ? parsed : null
  const fromCache = () => ({ pages: c.pages, cached: true, error: c.error, mtime, size, ocr: c.ocr, quality: wordish(c.pages.join('\n')) })
  if (!force && c) {
    // Within a millisecond is the same file (SPEC §20.119): Drive keeps whole milliseconds and a PDF fetched from Quercus a
    // fraction, so the Mac's copy and the server's rounded 1 ms apart and each rewrote the other's cache every day. Whole
    // milliseconds on both sides: a raw mtimeMs carries float noise at the edge (…204.99999 for a file set to …205).
    if (Math.abs(c.mtime - mtime) <= 1 && c.size === size) {
      // A cache written by a reader that did not want OCR (the app's doc-index, the ask context builder — both
      // take the default ocr:false) is still a valid v2 cache, so without this the batch pass sees a cache hit
      // and the gate never runs: the app silently clobbers an OCR'd sidecar and nothing but --force brings it
      // back. A hit only counts if it already carries OCR, or its text passes the gate, or we are not asking.
      // An error is final, but `OCR unavailable` only on a machine that has none either (SPEC §20.131).
      if (!ocr || !wantsOcr(c) || (c.error && !(await ocrReady()))) return fromCache()
    }
  }
  const paused = () => ({ ...(c ? fromCache() : { pages: [], cached: false, mtime, size, ocr: null, quality: 1 }), error: 'not read yet: left for the next pass', paused: true })
  if (until !== null && Date.now() >= until) return paused()
  let pages = [], error = null, ocrEngine = null
  try { pages = await extract(absPdf) } catch (e) { error = e?.message || String(e) }
  // The gate. Off by default: textFor runs on request paths (doc-index, the ask context builder) where a
  // ten-second OCR would be felt, so only the batch pass (scripts/pdf-text.mjs) asks for it.
  if (ocr && !error) {
    const score = wordish(pages.join('\n')), images = imageOnly(pages)
    if (images || score < WORDISH_MIN) {
      const got = await ocrExtract(absPdf, { until, key: `${mtime} ${size}` })
      if (got === PAUSED) return paused()
      const better = got && wordish(got.join('\n'))
      // no layer at all: any words OCR finds are better than none; a bad layer: OCR has to read more like prose
      if (got && (images ? denseLen(got.join('')) > denseLen(pages.join('')) : better > score)) { pages = got; ocrEngine = 'vision' }
      else if (!got) {
        const why = (await ocrReady()) ? 'OCR failed on it' : `${MISSING} — run bin/install-ocr.sh`
        error = `${images ? `no text layer (${pages.length} pages of images)` : `text layer unreadable (wordish ${score.toFixed(2)})`} and ${why}`
      }
      else error = images ? `no text layer (${pages.length} pages of images), and OCR found no words either` : `text layer unreadable (wordish ${score.toFixed(2)}); OCR did no better (${better.toFixed(2)})`
    }
  }
  const next = { pages, error, ocr: ocrEngine }
  // Words are never replaced by the lack of them (SPEC §20.131): the server cannot read a scan the Mac has read. The cache has
  // to be about this PDF: the same size (a copy restamped), or a newer one than this copy. Else it is another document's.
  if (c && hasWords(c) && !hasWords(next) && (c.size === size || c.mtime > mtime)) {
    // OCR ran here and had nothing better: the words take this PDF's mtime, or every run would try the same OCR again
    if (write && c.size === size && OCR_SAID.test(error || '')) await atomicWrite(cachePath(absPdf), serialize({ mtime, size, pages: c.pages, ocr: c.ocr }))
    return fromCache()
  }
  // A cache with no words is as old as its PDF, so the assets copy (rclone --update: newer wins) prefers one with words,
  // whichever machine wrote last.
  if (write) await atomicWrite(cachePath(absPdf), serialize({ mtime, size, ...next }), noWords(next) ? { at: mtime } : {})
  return { pages, cached: false, error, mtime, size, ocr: ocrEngine, quality: wordish(pages.join('\n')) }
}
// Measured 2026-09-09 (M-series, Node 24.14, pdfjs 6.3.289): 16-page deck 66 ms, 24-page study sheet 144 ms,
// 6-page syllabus 30 ms; worst event-loop stall 22 ms. If a real stall is ever observed, move extract() into a
// worker_threads worker — this is the only file that changes.
