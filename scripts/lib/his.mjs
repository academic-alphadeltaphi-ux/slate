// What on a page is the student's (SPEC §20.129). His ink is anchored to the layout of the page's text, so a script that rewrites a
// page asks here first, and on doubt the answer is his.
import fs from 'node:fs/promises'
import path from 'node:path'
import { onDiskName } from './platform.mjs'

// A card the sync put on a page: a file with nothing but its source. The app gives every element it adds a `z` or a place
// (x/y, flowAfter, parent), so anything else is his — ink, a highlight, a container, a file he added, a card he moved.
const CARD_TYPES = new Set(['file', 'image', 'media']), CARD_KEYS = new Set(['id', 'type', 'src', 'size', 'display'])
export const isHis = el => !(el && CARD_TYPES.has(el.type) && Object.keys(el).every(k => CARD_KEYS.has(k)))
// `layout`: a parsed .blocks.json, undefined when the page has none.
export function marksIn(layout) {
  if (layout === undefined) return false
  if (!layout || typeof layout !== 'object') return true
  return layout.elements === undefined ? false : !Array.isArray(layout.elements) || layout.elements.some(isHis)
}
// `page`: the absolute path of its .md, which need not exist.
export async function hasMarks(page) {
  const dir = path.dirname(page)
  let raw
  try { raw = await fs.readFile(path.join(dir, await onDiskName(dir, `${path.basename(page, '.md')}.blocks.json`)), 'utf8') } catch (e) { return e.code !== 'ENOENT' }
  try { return marksIn(JSON.parse(raw)) } catch { return true }
}

// A page the Quercus sync writes and rewrites, by the line it puts under the title: a Quercus page, Links, the announcement index.
export const SYNC_PAGE = /^_(?:Quercus .*\[open on Quercus\]\(|Every external link in the course modules, rewritten each sync\.|Synced \d{4}-\d{2}-\d{2}\. One page per announcement)/m
