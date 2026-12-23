// Where the Quercus access key comes from (SPEC §21) — one answer for every script and the server.
//   1. CANVAS_API_TOKEN in the environment: a test, a one-off, the brother simulation.
//   2. The macOS keychain, service "slate-quercus": the item setup writes (`node scripts/setup.mjs token`). A key in
//      the keychain is not in any file that gets backed up, zipped or shared, and `security` is part of macOS itself,
//      not the developer tools, so asking it never wakes a dialog (server/devtools.js).
//   3. The Claude desktop config's canvas MCP entry — where the student's own install has kept it since the first sync.
// Every script that talks to Quercus calls requireQuercusAuth() and never reads a config file itself.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { WIN, LOCAL_APP, PLATFORM, powershell } from './platform.mjs'
import { fetchSafe } from './net.mjs'

export const SERVICE = process.env.SLATE_KEYCHAIN_SERVICE || 'slate-quercus'
export const DEFAULT_API = 'https://q.utoronto.ca/api/v1'
const desktopConfig = () => path.join(os.homedir(), 'Library/Application Support/Claude/claude_desktop_config.json')
const sec = (args, opts = {}) => execFileSync('security', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], ...opts })

// Windows has no keychain the command line can read back from; the key is wrapped with DPAPI — the user's own Windows
// protection, what browsers use for saved passwords — into %LOCALAPPDATA%\Slate\<service>.dpapi. PowerShell does the
// wrapping; the key reaches it through the environment, never on a command line (SPEC §21.7).
const dpapiFile = () => path.join(LOCAL_APP, 'Slate', `${SERVICE}.dpapi`)
const PS_PROTECT = "Add-Type -AssemblyName System.Security; $b = [Text.Encoding]::UTF8.GetBytes($env:SLATE_SECRET); $p = [Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'); [IO.File]::WriteAllBytes($env:SLATE_SECRET_FILE, $p)"
const PS_UNPROTECT = "Add-Type -AssemblyName System.Security; $p = [IO.File]::ReadAllBytes($env:SLATE_SECRET_FILE); [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($p, $null, 'CurrentUser')))"
export function keychainToken() {
  if (WIN) { const f = dpapiFile(); if (!fs.existsSync(f)) return null; try { return powershell(PS_UNPROTECT, { env: { ...process.env, SLATE_SECRET_FILE: f } }).trim() || null } catch { return null } }
  try { return sec(['find-generic-password', '-s', SERVICE, '-w']).trim() || null } catch { return null }
}
// -U updates an item that is already there instead of failing on it.
export function storeToken(token) {
  if (WIN) { const f = dpapiFile(); fs.mkdirSync(path.dirname(f), { recursive: true }); powershell(PS_PROTECT, { env: { ...process.env, SLATE_SECRET: String(token), SLATE_SECRET_FILE: f } }); return }
  sec(['add-generic-password', '-a', os.userInfo().username, '-s', SERVICE, '-U', '-w', String(token)])
}
export function forgetToken() {
  if (WIN) { try { fs.rmSync(dpapiFile(), { force: true }) } catch { } return }
  try { sec(['delete-generic-password', '-s', SERVICE]) } catch { }
}
export function desktopToken() {
  try { const env = JSON.parse(fs.readFileSync(desktopConfig(), 'utf8')).mcpServers.canvas.env; return env.CANVAS_API_TOKEN ? { token: env.CANVAS_API_TOKEN, api: env.CANVAS_API_URL || DEFAULT_API } : null } catch { return null }
}
// → { token, api, from: 'env' | 'keychain' | 'claude-desktop' }, or null when nothing on this Mac holds a key.
export function quercusAuth() {
  if (process.env.CANVAS_API_TOKEN) return { token: process.env.CANVAS_API_TOKEN, api: process.env.CANVAS_API_URL || DEFAULT_API, from: 'env' }
  const k = keychainToken(); if (k) return { token: k, api: process.env.CANVAS_API_URL || DEFAULT_API, from: 'keychain' }
  const d = desktopToken(); if (d) return { ...d, from: 'claude-desktop' }
  return null
}
export const NO_TOKEN = 'No Quercus access key is stored on this computer. Setup stores one (`node scripts/setup.mjs token`): q.utoronto.ca → Account → Settings → + New Access Token, Expires set to the latest date it allows.'
// The same error, naming every place quercusAuth() looked and what it found there (SPEC §20.87) — on the server the key
// comes from a root-only env file that the wrapper names in SLATE_ENV_FILE, and "not on this computer" sent nobody there.
// `fsx`, `env` and `platform` are for the test.
export function noTokenMessage({ env = process.env, platform = PLATFORM, fsx = fs } = {}) {
  const where = []
  const file = env.SLATE_ENV_FILE
  const fileState = !file ? null : !fsx.existsSync(file) ? 'missing' : (() => { try { fsx.accessSync(file, fs.constants.R_OK); return 'readable, but it sets no CANVAS_API_TOKEN' } catch { return 'not readable by this user (systemd reads it as root through EnvironmentFile=; started by hand, use sudo or export the variable)' } })()
  where.push(`CANVAS_API_TOKEN in the environment: not set${file ? ` (env file ${file}: ${fileState})` : ''}`)
  if (platform === 'win32') where.push(`the DPAPI file ${dpapiFile()}: none`)
  else if (platform === 'darwin') where.push(`the macOS keychain, service "${SERVICE}": none`)
  else where.push(`the macOS keychain: not on ${platform}`)
  where.push(`the Claude desktop config ${desktopConfig()}: ${fsx.existsSync(desktopConfig()) ? 'no canvas entry with CANVAS_API_TOKEN' : 'missing'}`)
  const store = platform === 'darwin' || platform === 'win32' ? 'Setup stores one (`node scripts/setup.mjs token`)'
    : `On this server it goes in ${file || 'the env file the wrapper reads (/etc/slate/morning.env)'}, as CANVAS_API_TOKEN=<key>, mode 0600, owned by root`
  return `No Quercus access key found. Looked in: ${where.join('; ')}. ${store}: q.utoronto.ca → Account → Settings → + New Access Token, Expires set to the latest date it allows.`
}
export function requireQuercusAuth() { const a = quercusAuth(); if (!a) throw new Error(noTokenMessage()); return a }
// A quick check that a key works: → { ok, name, id } or { ok: false, status }.
export async function probeToken(token, api = DEFAULT_API) {
  const r = await fetchSafe(api + '/users/self', { headers: { Authorization: 'Bearer ' + token } }).catch(() => null)
  if (!r) return { ok: false, status: 0 }
  if (!r.ok) return { ok: false, status: r.status }
  const j = await r.json().catch(() => ({}))
  return { ok: true, name: j.name || j.short_name || null, id: j.id || null }
}
