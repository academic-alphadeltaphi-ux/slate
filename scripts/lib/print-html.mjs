// Print an HTML document to PDF with headless Chrome (SPEC §18.4, §20.67) — the same road scripts/render-sheet.mjs
// takes for a study sheet, made a function: slate renders PDFs, not HTML, so anything authored as HTML becomes a
// printout before it reaches a page.
//
// The document is served over loopback rather than opened as file:// (Chrome will not load a page's siblings
// reliably from disk), on a port the OS picks, so two printers never race and the test range 5195–5199 is left alone.
// `dirs` maps a URL prefix to a folder on disk — `{ _images: '/…/Textbook/_images' }` — so the HTML can say
// `<img src="_images/fig.png">` without a copy of every figure beside it.
//
//   await printHtml({ html, out: '/abs/file.pdf', dirs: { _images: '/abs/images' } })
//
// SLATE_FAKE_PRINT=1 writes a one-page placeholder PDF instead of running Chrome: the test suite's way of
// exercising everything around the print without a browser.
import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { spawn } from 'node:child_process'

// The browser, for every script that prints (this file and scripts/render-sheet.mjs; SPEC §20.89): SLATE_CHROME if it
// names a file; on a Mac or a PC the system's browsers, then Playwright's own Chromium (`npx playwright install
// chromium`), newest first. On Linux (the server) Playwright's comes first: the box's setup installs that pinned build
// (Playwright 1.63.0, chromium-1243, the Mac's), where an apt Google Chrome moves with every upgrade, and Ubuntu's own
// chromium is a snap, whose private /tmp would hide the PDF it printed from the script waiting for it.
const MAC_APPS = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
const WIN_APPS = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
// Where Playwright keeps its browsers (PLAYWRIGHT_BROWSERS_PATH, else its per-OS cache), and the executable inside a
// chromium-<revision> folder on each OS: Playwright 1.63 names them chrome-linux64 (x86_64, the server),
// chrome-linux-arm64, chrome-mac-arm64…; older ones chrome-linux and chrome-mac.
export function playwrightChromes({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const base = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0' ? env.PLAYWRIGHT_BROWSERS_PATH
    : platform === 'darwin' ? path.join(home, 'Library', 'Caches', 'ms-playwright')
      : platform === 'win32' ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright')
        : path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'ms-playwright')
  let revs = []
  try { revs = fss.readdirSync(base).filter(n => /^chromium-\d+$/.test(n)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9))) } catch { }
  const inside = platform === 'darwin'
    ? [['chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'], ['chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'], ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium']]
    : platform === 'win32' ? [['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe']]
      : [['chrome-linux64', 'chrome'], ['chrome-linux-arm64', 'chrome'], ['chrome-linux', 'chrome']]
  return revs.flatMap(r => inside.map(parts => path.join(base, r, ...parts)))
}
export function chromeCandidates({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const pw = playwrightChromes({ env, platform, home })
  if (platform === 'darwin') return [...MAC_APPS, ...pw]
  if (platform === 'win32') return [...WIN_APPS, ...pw]
  return [...pw, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser']
}
const exists = async p => { try { await fs.access(p); return true } catch { return false } }
export async function findChrome({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.SLATE_CHROME && await exists(env.SLATE_CHROME)) return env.SLATE_CHROME
  for (const p of chromeCandidates({ env, platform, home })) if (await exists(p)) return p
  return null
}
// The flags every print adds to its own, the ones Playwright starts its Chromium with. No keychain and no password store:
// Playwright's Chromium on a Mac printed the PDF and then waited on the keychain for ever, never exiting (2026-11-03), and
// a headless server has no keyring to wait on. On Linux also --no-sandbox: Ubuntu 24.04's AppArmor refuses the
// unprivileged user namespaces Chromium's sandbox is built on, for any Chromium without a profile of its own, and the
// browser then exits before printing. What it prints is slate's own HTML, served on loopback. SLATE_CHROME_SANDBOX=1
// keeps the sandbox (a box that allows it).
export const chromeFlags = ({ env = process.env, platform = process.platform } = {}) => ['--no-first-run', '--password-store=basic', '--use-mock-keychain',
  ...(platform === 'linux' && env.SLATE_CHROME_SANDBOX !== '1' ? ['--no-sandbox'] : [])]

const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' }

// A placeholder PDF: one blank Letter page, valid enough for pdf.js and for a size on a card.
const FAKE_PDF = () => {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>']
  let out = '%PDF-1.4\n', offs = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}

export async function printHtml({ html, out, dirs = {}, timeoutMs = 180_000 }) {
  await fs.mkdir(path.dirname(out), { recursive: true })
  if (process.env.SLATE_FAKE_PRINT === '1') { await fs.writeFile(out, FAKE_PDF()); return { fake: true } }
  const chrome = await findChrome()
  if (!chrome) throw new Error('No Chrome, Chromium or Edge found — cannot print to PDF (set SLATE_CHROME to the browser binary).')
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'slate-print-'))
  await fs.writeFile(path.join(tmp, 'index.html'), html)
  const roots = { '': tmp, ...Object.fromEntries(Object.entries(dirs).map(([k, v]) => [k.replace(/^\/|\/$/g, ''), v])) }
  const server = http.createServer(async (req, res) => {
    try {
      const url = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '')
      const [head, ...rest] = url.split('/')
      const base = roots[head] != null && rest.length ? roots[head] : roots['']
      const rel = roots[head] != null && rest.length ? rest.join('/') : url
      const file = path.resolve(base, rel || 'index.html')
      if (!file.startsWith(path.resolve(base))) { res.writeHead(403); return res.end() }
      const data = await fs.readFile(file)
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' })
      res.end(data)
    } catch { res.writeHead(404); res.end() }
  })
  await new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res) })
  const port = server.address().port
  try {
    const pdf = path.join(tmp, 'out.pdf')
    await new Promise((res, rej) => {
      const p = spawn(chrome, ['--headless', '--disable-gpu', ...chromeFlags(), '--no-pdf-header-footer', '--hide-scrollbars', '--run-all-compositor-stages-before-draw',
        `--print-to-pdf=${pdf}`, '--virtual-time-budget=30000', `http://127.0.0.1:${port}/index.html`], { stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      const timer = setTimeout(() => { p.kill('SIGKILL'); rej(new Error(`Chrome took longer than ${timeoutMs / 1000}s`)) }, timeoutMs)
      p.stderr.on('data', d => { err += d })
      p.on('error', e => { clearTimeout(timer); rej(e) })
      p.on('close', c => { clearTimeout(timer); c === 0 ? res() : rej(new Error(err.trim().split('\n').slice(-2).join(' ') || `Chrome exited ${c}`)) })
    })
    if (!(await exists(pdf))) throw new Error('Chrome produced no PDF')
    await fs.copyFile(pdf, out)
    return { fake: false, port }
  } finally {
    server.close()
    await fs.rm(tmp, { recursive: true, force: true })
  }
}
