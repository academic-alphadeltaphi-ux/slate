// The Mac's half of the notes sync (SPEC §20.88): is it on, and where does it go.
//
// Off unless this install's slate.config.json says `"notesSync": { "on": true }` (that file is one machine's and not in
// git, so the server's install never inherits it). SLATE_NOTES_SYNC=1|0 overrides it either way: a test, a terminal.
//   { "notesSync": { "on": true, "remote": "origin", "branch": "main", "assets": "slate-assets:Notebooks", "rclone": "~/bin/rclone" } }
// `assets` (or SLATE_ASSETS_REMOTE) names the rclone remote:path of the *.assets/ folders; unset, they are not copied.
//
// `root` is the notes folder that would sync. Only the live notes do (SPEC §20.94, root.mjs's notLiveRoot): any other root,
// or none named, is off whatever the switch (`switched`) says, and `notLive` says why. The config is the repo's, not the root's, so a
// server or a script started on a copy of the notes reads the live install's switch.
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { CONFIG, expandHome, notLiveRoot } from './root.mjs'

export function syncConfig({ env = process.env, file = CONFIG, root = null } = {}) {
  let cfg = {}
  try { const raw = JSON.parse(fs.readFileSync(file, 'utf8')).notesSync; cfg = raw === true ? { on: true } : raw && typeof raw === 'object' ? raw : {} } catch { }
  const flag = String(env.SLATE_NOTES_SYNC ?? '').trim()
  const switched = flag === '1' ? true : flag === '0' ? false : cfg.on === true
  const notLive = notLiveRoot(root, { file })
  const assets = env.SLATE_ASSETS_REMOTE || cfg.assets || null
  return { on: switched && !notLive, switched, ...(notLive ? { notLive } : {}), remote: cfg.remote || 'origin', branch: cfg.branch || 'main', assets, rclone: rcloneBin({ env, cfg }) }
}

// The rclone binary: SLATE_RCLONE, the config's, ~/bin/rclone (where this Mac's heartbeat has it), else the PATH's.
export function rcloneBin({ env = process.env, cfg = {} } = {}) {
  if (env.SLATE_RCLONE) return env.SLATE_RCLONE
  if (cfg.rclone) return expandHome(cfg.rclone)
  const home = path.join(os.homedir(), 'bin', 'rclone')
  return fs.existsSync(home) ? home : 'rclone'
}

// ---- rclone that cannot hang (SPEC §20.97) ---------------------------------------------------------------------------------
// On 2026-11-18 a copy sat 29 minutes with two seconds of CPU. Every call gets connect and idle timeouts and few retries, and
// runRclone a wall clock: SIGTERM at the deadline, SIGKILL twenty seconds later. Used by the assets copy and the Latent pickup.
export const SAFE = ['--contimeout', '30s', '--timeout', '2m', '--retries', '2', '--low-level-retries', '5']
// → { status, stdout, stderr, error, stopped }
export function runRclone(rclone, args, { minutes = 25, graceMs = 20_000 } = {}) {
  return new Promise(resolve => {
    let child
    try { child = spawn(rclone, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) } catch (error) { return resolve({ error }) }
    let stdout = '', stderr = '', stopped = false, done = false, kill = null
    const cap = s => (s.length > 32 * 1024 * 1024 ? s.slice(-16 * 1024 * 1024) : s)
    child.stdout.on('data', d => { stdout = cap(stdout + d) })
    child.stderr.on('data', d => { stderr = cap(stderr + d) })
    const term = setTimeout(() => { stopped = true; try { child.kill('SIGTERM') } catch { } kill = setTimeout(() => { try { child.kill('SIGKILL') } catch { } }, graceMs) }, minutes * 60_000)
    const finish = r => { if (done) return; done = true; clearTimeout(term); clearTimeout(kill); resolve({ stdout, stderr, stopped, ...r }) }
    child.on('error', error => finish({ error }))
    child.on('close', status => finish({ status }))
  })
}
