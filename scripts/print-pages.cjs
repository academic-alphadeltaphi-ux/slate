// The standalone printer (SPEC §20.10), run as its own Electron process by server/routes/export.js when the
// server is plain Node (`node server/index.js`, npm run dev, the tests):
//   node_modules/electron/dist/Electron.app/Contents/MacOS/Electron scripts/print-pages.cjs <manifest.json>
// The binary is invoked directly (the .bin shim needs `node` on PATH) with ELECTRON_RUN_AS_NODE removed from
// the environment, so this is a real Electron main process. The work itself lives in desktop/print.cjs, shared
// with Slate.app's in-process path; this file only reads the manifest, hides the Dock icon, and exits.
// CommonJS because Electron's main entry is.
const { app } = require('electron')
const fs = require('node:fs')
const { printPages } = require('../desktop/print.cjs')

// The lines go to the server through a pipe. When the server dies (a test that gave up, a crash), the pipe has no reader
// and the next write fails with EPIPE, reported a tick later as an 'error' event on the stream, which no try/catch around
// the write can see. Unheard, Electron shows it as a modal "A JavaScript error occurred in the main process" box on the
// screen and the process hangs behind it (2026-12-10, SPEC §20.106). A failed write means nobody reads us: stop.
let piped = true
const say = s => { if (piped) process.stdout.write(s + '\n') }
const manifestPath = process.argv.slice(1).reverse().find(a => a.endsWith('.json'))
let manifest = null
try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) } catch (e) { say('fail -1 cannot read the manifest: ' + (e && e.message)); process.exit(2) }

app.dock?.hide()                                   // no Dock icon, no focus stealing
app.on('window-all-closed', () => { })             // we exit ourselves once the last line is written
let job = null, bailing = false
const bail = () => { if (bailing) return; bailing = true; if (job) job.cancel(); setTimeout(() => app.exit(0), 300) }
const orphan = () => { piped = false; bail() }
process.on('SIGTERM', bail); process.on('SIGINT', bail)
process.stdout.on('error', orphan); process.stderr.on('error', orphan)
// The parent watch: a server killed while a page loads leaves nothing to write for up to 90 s, so the pipe alone would
// notice late. Reparented (ppid changed: to launchd, init or a subreaper) or the parent's pid gone means the same thing.
const PARENT = process.ppid
const parentGone = () => {
  if (PARENT <= 1) return false                    // started by launchd/init itself: nothing to watch
  if (process.ppid !== PARENT) return true
  try { process.kill(PARENT, 0); return false } catch (e) { return e.code === 'ESRCH' }
}
setInterval(() => { if (parentGone()) orphan() }, 2000).unref()

app.whenReady().then(async () => {
  if (bailing) return
  job = printPages(manifest, say)
  await job.done
  app.exit(0)
}).catch(e => { say('fail -1 ' + String((e && e.message) || e).replace(/\s+/g, ' ')); app.exit(1) })
