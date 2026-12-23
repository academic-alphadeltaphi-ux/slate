// Ink: stroke data in, SVG paths out. Strokes are stored as arrays of [x, y, pressure, t] in
// page pixels (or relative to a parent element), never as images. SPEC.md §5.
import { getStroke } from 'perfect-freehand'

export const INK_COLORS = ['#1d1d1f', '#f2f2f7', '#2563eb', '#e11d48', '#16a34a', '#ea580c', '#7c3aed', '#ffd60a']
export const INK_SIZES = [1.5, 2.5, 3.5, 5, 7, 10]          // pen width in page px
export const ERASER_SIZES = [6, 12, 22, 36]                 // eraser radius in page px
export const newStrokeId = () => Math.random().toString(36).slice(2, 8)
export const isDarkTheme = () => { const t = document.documentElement.dataset.theme; return t === 'dark' || (t !== 'light' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) }
export const defaultInkColor = () => (isDarkTheme() ? '#f2f2f7' : '#1d1d1f')
// What the neutral ink looks like in the other theme, when "ink follows theme" is on.
export const inkColorMap = (adapt, dark) => (!adapt ? {} : dark ? { '#1d1d1f': '#f2f2f7' } : { '#f2f2f7': '#1d1d1f' })
export const compactPoint = (x, y, p, t) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round((p ?? 0.5) * 100) / 100, Math.round(t)]
export const HIGHLIGHTER_FACTOR = 3.2
export const halfWidth = s => (s.tool === 'highlighter' ? (s.width * HIGHLIGHTER_FACTOR) / 2 : s.width / 2)
// Writing, as recognition and the ink menu mean it: not a highlighter mark and not a shape (SPEC §20.82).
export const isWriting = s => !!s && s.tool !== 'highlighter' && !s.shape && Array.isArray(s.points) && s.points.length > 0

// ---- shapes and the square-nib highlighter (SPEC §20.82) ----------------------------------------------------------
// A shape is an ordinary pen stroke with a `shape` key ('line' | 'arrow' | 'rect' | 'ellipse'), its outline cut into
// points every few pixels so the partial eraser, the lasso and the page's extent treat it as any other stroke. It is
// drawn as an even line through those points: no pressure, no smoothing.
export const SHAPES = ['line', 'arrow', 'rect', 'ellipse']
const STEP = 4
const r1 = v => Math.round(v * 10) / 10
// [[x, y], …] → stored points, every segment cut at STEP px. A single corner list stays exact at its corners.
function densify(pts) {
  const out = []
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i]
    if (i) {
      const [px, py] = pts[i - 1], n = Math.floor(Math.hypot(x - px, y - py) / STEP)
      for (let j = 1; j < n; j++) out.push([r1(px + ((x - px) * j) / n), r1(py + ((y - py) * j) / n), 0.5, 0])
    }
    out.push([r1(x), r1(y), 0.5, 0])
  }
  return out
}
// The far end b of a line from a, straightened: Shift turns it to the nearest 45°; without Shift a line within 8° of
// level or plumb is made exactly level or plumb (an axis, an underline). A clear diagonal keeps its angle.
const LEVEL = (8 * Math.PI) / 180
export function straighten(a, b, shift = false) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy)
  if (!len) return b
  const ang = Math.atan2(dy, dx), step = shift ? Math.PI / 4 : Math.PI / 2, near = Math.round(ang / step) * step
  if (!shift && Math.abs(ang - near) > LEVEL) return b
  const ux = Math.cos(near), uy = Math.sin(near), t = dx * ux + dy * uy
  return { x: a.x + ux * t, y: a.y + uy * t }
}
// The points of a shape dragged from a to b (same space as the stroke). Shift: a square, a circle, 45° steps.
export function shapePoints(kind, a, b, { shift = false, width = 2.5 } = {}) {
  if (kind === 'line' || kind === 'arrow') {
    const e = straighten(a, b, shift)
    if (kind === 'line') return densify([[a.x, a.y], [e.x, e.y]])
    // An open V at the tip, drawn in the same stroke: shaft, one barb and back, the other barb.
    const ang = Math.atan2(e.y - a.y, e.x - a.x), head = Math.min(Math.max(10, width * 4), Math.hypot(e.x - a.x, e.y - a.y) * 0.6), spread = (28 * Math.PI) / 180
    const barb = s => [e.x - head * Math.cos(ang + s), e.y - head * Math.sin(ang + s)]
    return densify([[a.x, a.y], [e.x, e.y], barb(spread), [e.x, e.y], barb(-spread)])
  }
  let w = b.x - a.x, h = b.y - a.y
  if (shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m }
  const x0 = Math.min(a.x, a.x + w), y0 = Math.min(a.y, a.y + h), x1 = Math.max(a.x, a.x + w), y1 = Math.max(a.y, a.y + h)
  if (kind === 'rect') return densify([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]])
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2
  const n = Math.max(24, Math.ceil((Math.PI * (rx + ry)) / STEP)), ring = []
  for (let i = 0; i <= n; i++) { const t = (i / n) * Math.PI * 2; ring.push([r1(cx + rx * Math.cos(t)), r1(cy + ry * Math.sin(t)), 0.5, 0]) }
  return ring
}
const shapeClosed = s => s.shape === 'rect' || s.shape === 'ellipse'
function polylinePath(pts, closed) {
  const n = closed && pts.length > 2 ? pts.length - 1 : pts.length   // a closed outline repeats its first point; Z joins it
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`
  for (let i = 1; i < n; i++) d += ` L ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)}`
  if (pts.length === 1) d += ` L ${(pts[0][0] + 0.1).toFixed(1)} ${pts[0][1].toFixed(1)}`
  return closed ? d + ' Z' : d
}

// The highlighter the student asked for on 2026-10-29: a square tip, so a pass over a line is a rectangle with sharp corners
// (the round marker made every turn of a back-and-forth pass a half-circle), and new marks share one layer in which
// nothing stacks (InkSvg). New strokes carry `nib: 'square'`; strokes without it keep the round marker.
// The swept area of an axis-aligned square of half side h along the centreline: per segment, the convex hull of the
// square at both ends (a hexagon, or a rectangle when the segment is level or plumb). All hulls wind the same way, so
// one path with the default fill rule is their union. The centreline is thinned first (Douglas–Peucker, 0.6 px): a pass
// is a few straight runs, and 600 raw points would be 600 hulls.
function thin(pts, tol) {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [i, j] = stack.pop(), [ax, ay] = pts[i], [bx, by] = pts[j]
    let far = -1, fd = tol
    for (let k = i + 1; k < j; k++) { const d = segDist(pts[k][0], pts[k][1], ax, ay, bx, by); if (d > fd) { fd = d; far = k } }
    if (far > 0) { keep[far] = 1; stack.push([i, far], [far, j]) }
  }
  return pts.filter((_, k) => keep[k])
}
function hull(ps) {
  ps.sort((p, q) => p[0] - q[0] || p[1] - q[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lo = [], hi = []
  for (const p of ps) { while (lo.length > 1 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p) }
  for (let i = ps.length - 1; i >= 0; i--) { const p = ps[i]; while (hi.length > 1 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p) }
  return lo.slice(0, -1).concat(hi.slice(0, -1))
}
function squareNibPath(pts, h) {
  const c = thin(pts, 0.6), corners = ([x, y]) => [[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]]
  const poly = vs => `M ${vs.map(v => `${v[0].toFixed(1)} ${v[1].toFixed(1)}`).join(' L ')} Z`
  if (c.length === 1) return poly(hull(corners(c[0])))
  let d = ''
  for (let i = 1; i < c.length; i++) d += poly(hull([...corners(c[i - 1]), ...corners(c[i])]))
  return d
}
// Hold to snap (highlighter only): the stroke so far as one straight bar along its length — the principal axis of its
// points, levelled when within 8° of level or plumb — from the end farther from the pen (the anchor) to the nearer one.
export function snapBar(points, pen) {
  const n = points.length; let mx = 0, my = 0
  for (const p of points) { mx += p[0]; my += p[1] }
  mx /= n; my /= n
  let sxx = 0, syy = 0, sxy = 0
  for (const p of points) { const dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy }
  let ang = 0.5 * Math.atan2(2 * sxy, sxx - syy)
  const near = Math.round(ang / (Math.PI / 2)) * (Math.PI / 2)
  if (Math.abs(ang - near) <= LEVEL) ang = near
  const ux = Math.cos(ang), uy = Math.sin(ang)
  let t0 = Infinity, t1 = -Infinity
  for (const p of points) { const t = (p[0] - mx) * ux + (p[1] - my) * uy; if (t < t0) t0 = t; if (t > t1) t1 = t }
  const e0 = { x: mx + ux * t0, y: my + uy * t0 }, e1 = { x: mx + ux * t1, y: my + uy * t1 }
  const d0 = Math.hypot(pen.x - e0.x, pen.y - e0.y), d1 = Math.hypot(pen.x - e1.x, pen.y - e1.y)
  return d0 >= d1 ? { anchor: e0, free: e1 } : { anchor: e1, free: e0 }
}
export const barPoints = (a, b) => densify([[a.x, a.y], [b.x, b.y]])

function outlineToPath(pts) {
  if (!pts.length) return ''
  const d = [`M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`]
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length]
    d.push(`Q ${a[0].toFixed(1)} ${a[1].toFixed(1)} ${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2).toFixed(1)}`)
  }
  return d.join(' ') + ' Z'
}
// Smooth centreline through the points (quadratic through midpoints). Used for the flat highlighter.
function centerlinePath(pts) {
  if (pts.length === 1) return `M ${pts[0][0]} ${pts[0][1]} L ${pts[0][0] + 0.1} ${pts[0][1]}`
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2
    d += ` Q ${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`
  }
  const l = pts[pts.length - 1]
  return d + ` L ${l[0].toFixed(1)} ${l[1].toFixed(1)}`
}

// Returns { d, fill } for pens (a filled outline that follows pressure) and the square-nib highlighter (its swept
// area), or { d, strokeWidth, cap, join } for the round highlighter (a flat marker: constant width, butt ends) and
// shapes (an even line).
// The width follows the stroke's own pressure whenever it varies, whatever the pointerdown called the device: a third of
// the student's Huion strokes begin as `mouse` while carrying the pen's pressure, and it was thrown away for a width guessed from
// speed. A stroke at 0 throughout is a pen whose pressure was lost — a pressed device with no sensor sends 0.5, never 0 —
// and is drawn at a steady 0.5, the pen's own size; drawn at 0 (or simulated from a 0 seed) it was a hairline: every one
// of the 1,457 strokes the student wrote on 2026-10-13 while his Huion driver sent no pressure. Anything else draws as before.
const varies = pts => pts.some(p => p[2] !== pts[0][2])
export function strokePath(stroke, { scale = 1, offset = { x: 0, y: 0 }, live = false } = {}) {
  const pts = stroke.points.map(p => [p[0] * scale + offset.x, p[1] * scale + offset.y, p[2]])
  if (stroke.tool === 'highlighter' && stroke.nib === 'square') return { d: squareNibPath(pts, (stroke.width * HIGHLIGHTER_FACTOR * scale) / 2), fill: true }
  if (stroke.tool === 'highlighter') return { d: centerlinePath(pts), strokeWidth: stroke.width * HIGHLIGHTER_FACTOR * scale, cap: 'butt', join: 'round' }
  if (stroke.shape) return { d: polylinePath(pts, shapeClosed(stroke)), strokeWidth: stroke.width * scale, cap: shapeClosed(stroke) ? 'butt' : 'round', join: stroke.shape === 'rect' ? 'miter' : 'round' }
  const flat = !varies(pts), lost = flat && pts[0][2] === 0
  const outline = getStroke(lost ? pts.map(p => [p[0], p[1], 0.5]) : pts, { size: stroke.width * scale, thinning: 0.62, smoothing: 0.5, streamline: live ? 0.35 : 0.45, simulatePressure: flat && !lost && !stroke.pen, last: !live })
  return { d: outlineToPath(outline), fill: true }
}

// Cached per stroke: the page's size, the eraser and every drag frame ask for the bounds of every stroke, and on a page
// of 127,000 points that scan was 6 ms of each frame. A committed stroke never changes; the point count catches the
// live one, which grows in place.
const boundsCache = new WeakMap()
export function strokeBounds(stroke) {
  const c = boundsCache.get(stroke)
  if (c && c.n === stroke.points.length) return c.b
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of stroke.points) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1] }
  const b = Object.freeze({ x0, y0, x1, y1 })
  boundsCache.set(stroke, { n: stroke.points.length, b })
  return b
}
// Extent of all ink on the page, in page coordinates, so the paper grows as you draw.
export function inkBounds(elements, pos) {
  let w = 0, h = 0
  const hidden = new Set(elements.filter(e => e.hidden).map(e => e.id))
  for (const el of elements) {
    if (el.type !== 'ink' || !el.strokes?.length || (el.parent && hidden.has(el.parent))) continue
    let off = { x: 0, y: 0 }, k = 1
    if (el.parent) { const p = pos.get(el.parent); if (!p) continue; off = { x: p.x, y: p.y }; k = el.parentW && typeof p.w === 'number' ? p.w / el.parentW : 1 }
    for (const s of el.strokes) { const b = strokeBounds(s), hw = halfWidth(s); w = Math.max(w, off.x + (b.x1 + hw) * k); h = Math.max(h, off.y + (b.y1 + hw) * k) }
  }
  return { w, h }
}

const segDist = (x, y, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2))
  return Math.hypot(ax + t * dx - x, ay + t * dy - y)
}
// Whole-stroke eraser: does the circle (x, y, radius) touch the stroke? Coordinates in stroke space.
export function hitStroke(stroke, x, y, radius) {
  const b = strokeBounds(stroke), r = radius + halfWidth(stroke)
  if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) return false
  const pts = stroke.points
  if (pts.length === 1) return Math.hypot(pts[0][0] - x, pts[0][1] - y) <= r
  for (let i = 1; i < pts.length; i++) if (segDist(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= r) return true
  return false
}
// Partial eraser: remove the part of the stroke inside the circle. Returns null when untouched,
// otherwise the surviving pieces as new strokes (possibly none).
export function eraseStrokePartial(stroke, x, y, radius) {
  const b = strokeBounds(stroke), r = radius + halfWidth(stroke)
  if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) return null
  const pts = stroke.points
  const keep = pts.map(p => Math.hypot(p[0] - x, p[1] - y) > r)
  const cut = new Array(pts.length).fill(false)
  for (let i = 1; i < pts.length; i++) if (keep[i - 1] && keep[i] && segDist(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= r) cut[i] = true
  if (keep.every(Boolean) && !cut.some(Boolean)) return null
  const out = []
  let run = []
  const flush = () => { if (run.length >= 2) out.push({ ...stroke, id: newStrokeId(), points: run }); run = [] }
  for (let i = 0; i < pts.length; i++) { if (cut[i]) flush(); if (keep[i]) run.push(pts[i]); else flush() }
  flush()
  return out
}
