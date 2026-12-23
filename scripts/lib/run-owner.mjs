// Which session a run belongs to (SPEC §20.78). A morning run is closed by the session that opened it, at its last step
// (`brain.mjs run done`); a session that dies first never gets there. r-rndige (2026-10-23) lost its session to an
// "OAuth token revoked" 401 a day and a half in, r-yxt66p (2026-10-26) to Claude.app being quit while its coordinator
// waited on the critic — and each stayed open, read as running by Home and the watchers, until the next run started.
// So `run start` notes the Claude Code process it runs under, and anything that reads the run can ask whether that process
// is still there.
//
// The owner is the nearest ancestor named `claude`: brain.mjs runs under a shell the session's Bash tool started, inside
// the CLI the desktop app, Helper or a terminal launched. None (a plain terminal, Windows, a test) → null, and only the
// 8-hour rule closes the run. Never throws.
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

// The machine a run belongs to (SPEC §20.87). The Mac and the server share the notes through git, and a pid means
// something only on the machine that handed it out: without the host, the server's first brain.mjs call would close a run
// open on the Mac as "its session ended". SLATE_HOST names it outright; else the host name's first label, lower case —
// macOS adds and drops `.local` or a network's own domain as it moves.
export const thisHost = (env = process.env) => String(env.SLATE_HOST || os.hostname() || '').split('.')[0].toLowerCase() || null

// pid → { ppid, comm } for every process; an empty map where `ps` is missing (Windows) or fails. `-A -o`, not `-axo`:
// the same on macOS, and the POSIX spelling procps on the Linux server is sure to take (SPEC §20.89).
export function listProcesses() {
  if (process.platform === 'win32') return Promise.resolve(new Map())
  return new Promise(res => execFile('ps', ['-A', '-o', 'pid=,ppid=,comm='], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (e, out) => {
    const map = new Map()
    if (!e) for (const line of String(out).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
      if (m) map.set(Number(m[1]), { ppid: Number(m[2]), comm: m[3] })
    }
    res(map)
  }))
}

// → { pid, name, host } of the session this process runs under, or null. `SLATE_RUN_OWNER=<pid>` names it outright (the suite).
export async function findOwner({ pid = process.pid, procs = null, env = process.env } = {}) {
  const host = thisHost(env)
  if (/^\d+$/.test(env.SLATE_RUN_OWNER || '')) return { pid: Number(env.SLATE_RUN_OWNER), name: 'SLATE_RUN_OWNER', ...(host ? { host } : {}) }
  try {
    const table = procs || await listProcesses()
    for (let p = table.get(pid)?.ppid, i = 0; p > 1 && i < 40; p = table.get(p)?.ppid, i++) {
      const e = table.get(p); if (!e) return null
      if (path.basename(e.comm) === 'claude') return { pid: p, name: 'claude', ...(host ? { host } : {}) }
    }
  } catch { }
  return null
}

// true: the process is there (or is someone else's); false: it is gone; null: no owner, or no way to tell — which is
// also the answer for a run another machine owns (its `host`), left to the 8-hour rule. A run with no host (before
// §20.87) is judged here, as before. A pid the system has since handed to another process reads as alive — the 8-hour
// rule is the backstop for that. `host` is for the test.
export function ownerAlive(owner, { host = thisHost() } = {}) {
  if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 1) return null
  if (owner.host && host && String(owner.host).toLowerCase() !== host) return null
  try { process.kill(owner.pid, 0); return true }
  catch (e) { return e.code === 'EPERM' ? true : e.code === 'ESRCH' ? false : null }
}
