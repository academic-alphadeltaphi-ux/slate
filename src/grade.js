// The grade model. Pure functions over a course's `grading` block (scripts/lib/terms.mjs) and a
// map of scores, so the Home screen, the morning email and any script agree to the decimal.
//
// scores: { [componentKey]: { [itemKey]: 0..100 | null } }        for itemised components,
//         { [componentKey]: { avg: 0..100 | null, all?: [..] } }  for `many` components (quizzes, WebAssign): `all` is
//         every mark written so far, so a drop rule can apply; `avg` alone is used as is (the share of the year's
//         WebAssign total earned so far, SPEC §20.126, or a number typed into the simulator).
//         A `many` component that says how many it holds in the year (`count`) counts the share of them written (SPEC §20.132).
// A null is "not written yet". Everything is in percent of the item, never in raw points.
//
// A grading item marked `missed: true` (terms.mjs: a test he did not sit and will not make up) is a 0 with no mark, never
// "not written yet": it is never filled, a best-of rule drops it first, and a real mark — Quercus's or his — wins over it
// (SPEC §20.86).

export const LETTERS = [['A+', 90], ['A', 85], ['A-', 80], ['B+', 77], ['B', 73], ['B-', 70], ['C+', 67], ['C', 63], ['C-', 60], ['D+', 57], ['D', 53], ['D-', 50], ['F', 0]]
export const letterFor = pct => (pct == null ? null : LETTERS.find(([, min]) => pct >= min)?.[0] ?? 'F')

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
// An item may weigh more than its neighbours (`weight`, SPEC §20.114: a course whose Test 1 is 20% and Test 2 40% keeps one
// `tests` component, so both stay tests): the mean of [{ v, w }] by weight, every item 1 unless it says otherwise.
const wmean = xs => { const W = xs.reduce((a, x) => a + (x.w ?? 1), 0); return xs.length && W ? xs.reduce((a, x) => a + x.v * (x.w ?? 1), 0) / W : null }
// An item's mark: the one on file, else 0 for a missed item, else null (still to be written). A 0 Quercus posts for a
// missed item is that same zero, so it is dropped and ranked as the missed zero; any other mark is a mark.
const missedZero = (it, sc) => !!it.missed && !sc?.[it.key]
export const itemMark = (it, sc) => sc?.[it.key] ?? (it.missed ? 0 : null)

// A `many` component with a `count` and its marks on file (SPEC §20.132): ten quizzes a year, five written. `n` marks of `N`,
// `D` dropped by the end of the year. Null when it states no count or has only an average: it is then taken whole, as ever.
function seriesOf(comp, sc) {
  const all = comp.many && comp.count && Array.isArray(sc.all) ? sc.all.filter(x => typeof x === 'number') : []
  if (!all.length) return null
  const n = all.length, N = Math.max(comp.count, n)
  return { all, n, N, D: Math.floor(N * (comp.dropLowestFraction || 0) + 1e-3) }
}
const topOf = (xs, k) => [...xs].sort((a, b) => b - a).slice(0, k)

// The score of one component under one scheme: the mean of the items that count, after best-of
// and drop rules. `known` and `total` say how much of it has actually been written; `real` how many of the marks
// counted are marks, not missed zeros; `dropped` how many of a `many` component's marks its rule leaves out so far.
export function componentScore(comp, scheme, scores) {
  const sc = scores?.[comp.key] || {}
  const ser = seriesOf(comp, sc)
  if (ser) {
    // A zero is dropped at once, up to as many as the year drops, because nothing can score below it (as a missed test
    // under best-of); any other low mark in proportion to what is written, since a lower one may still come. `part` is the
    // share written of the marks that will count, `lost` the share gone to zeros the rule can no longer drop.
    const { all, n, N, D } = ser, zeros = all.filter(x => x === 0).length
    const dropped = Math.max(Math.floor(n * (comp.dropLowestFraction || 0) + 1e-3), Math.min(D, zeros))
    const kept = topOf(all, n - dropped)
    return { value: mean(kept), known: n, total: N, part: Math.min(1, kept.length / (N - D)), real: kept.filter(x => x > 0).length, dropped, lost: kept.filter(x => x === 0).length / (N - D) }
  }
  if (comp.many) {
    // `dropLowestFraction` (ECO206's checkpoints: "lowest 20% dropped") was declared in terms.mjs and printed by the
    // simulator, and never applied — the standing understated the course by the dropped quizzes (review of 2026-09-18).
    // floor(n · fraction) of the marks written so far are dropped: never more than the rule drops of the full set.
    // The 1e-3 is for a fraction written to four places: "1 of 11 dropped" as 0.0909 gives 11 × 0.0909 = 0.9999, which
    // floored to 0 and dropped nothing, ever (a brother's courses.json, 2026-09-30).
    const all = Array.isArray(sc.all) ? sc.all.filter(x => typeof x === 'number') : null
    if (all && all.length) {
      const drop = comp.dropLowestFraction ? Math.floor(all.length * comp.dropLowestFraction + 1e-3) : 0
      return { value: mean(topOf(all, all.length - drop)), known: 1, total: 1, real: 1, dropped: drop }
    }
    const v = sc.avg ?? null
    return { value: v, known: v == null ? 0 : 1, total: 1, real: v == null ? 0 : 1 }
  }
  const items = comp.items || []
  const best = scheme?.best?.[comp.key]
  // A missed zero is the first mark a best-of rule drops — nothing can score below it — up to as many as the rule drops
  // (best four of five: one). The rest of the component is then best-of over what is left, so the four still to come all
  // count and none of them is "written" yet.
  let drops = best ? Math.max(0, items.length - best) : 0
  const known = []
  for (const it of items) {
    const v = itemMark(it, sc); if (v == null) continue
    if (drops > 0 && missedZero(it, sc)) { drops--; continue }
    known.push({ v, w: it.weight ?? 1, real: !missedZero(it, sc) })
  }
  const counted = best ? [...known].sort((a, b) => b.v - a.v).slice(0, best) : known
  // How many items this component is graded out of: best-of N, or all of them. `part` is the share of it written: by count
  // under a best-of rule, else by the items' weights (equal unless an item says otherwise).
  const total = best || items.length
  const allW = items.reduce((a, it) => a + (it.weight ?? 1), 0)
  const part = best ? Math.min(known.length, total) / total : (allW ? known.reduce((a, x) => a + x.w, 0) / allW : 0)
  return { value: best ? mean(counted.map(x => x.v)) : wmean(counted), known: known.length, total, part, real: counted.filter(x => x.real).length }
}

// Course grade under one scheme, treating unknown components as `fill` (null = leave out and
// renormalise, which is Canvas's "current score"; a number = "if the rest comes in at X").
export function schemeGrade(grading, scheme, scores, fill = null) {
  let sum = 0, weight = 0, bonus = 0, written = 0, real = 0   // written: weight actually graded so far, item by item
  let lost = 0, zeros = 0   // points gone to a series' missed marks, and the weight those marks alone put in
  for (const comp of grading.components) {
    const w = scheme.weights[comp.key]
    // A bonus counts what has been earned of it, and is never assumed: filled at `fill`, a placement bonus nobody had yet
    // put "you finish at 101.6%" under a 95% slider and made every target look nearer than it is (2026-09-30).
    if (comp.bonus) { const v = componentScore(comp, scheme, scores).value; if (v != null) bonus += comp.bonus * v; continue }
    if (w == null) continue
    const s = componentScore(comp, scheme, scores)
    written += w * (s.part ?? Math.min(s.known, s.total) / s.total)
    const ser = seriesOf(comp, scores?.[comp.key] || {})
    lost += w * (s.lost || 0)
    let v = s.value
    if (fill != null) {
      // items still to be written count at `fill`; for best-of, the filled ones compete too. A missed item is not
      // still to be written: it stays 0, and best-of drops it as it drops any lowest mark.
      if (ser) v = mean(topOf([...ser.all, ...Array(ser.N - ser.n).fill(fill)], ser.N - ser.D))
      else if (comp.many) v = v ?? fill
      else {
        const vals = (comp.items || []).map(it => ({ v: itemMark(it, scores?.[comp.key]) ?? fill, w: it.weight ?? 1 }))
        const best = scheme.best?.[comp.key]
        v = best ? mean([...vals].map(x => x.v).sort((a, b) => b - a).slice(0, best)) : wmean(vals)
      }
    }
    if (v == null) continue
    if (fill != null || s.real) real++
    // Where he stands, a series weighs the share of it written: the quizzes still to come count neither for nor against.
    const share = ser && fill == null ? w * s.part : w
    if (ser && fill == null && !s.real) zeros += share
    sum += share * v; weight += share
  }
  const weightKnown = Math.round(written * 10) / 10
  const gone = lost ? { lost } : {}
  // Missed quizzes are no grade by themselves: with no real mark beside them there is what they cost, not a 0 % F.
  if (!(real ? weight : weight - zeros)) return { grade: null, weightKnown, bonus, ...gone }
  // missedOnly: every mark this grade rests on is a missed zero (standing ranks it below a scheme with nothing yet)
  return { grade: sum / weight + bonus, weightKnown, bonus, ...gone, ...(real ? {} : { missedOnly: true }) }
}

// Where he stands: every scheme evaluated, the best one chosen (that is what the registrar does). A scheme whose only
// marks are missed zeros ranks below one with nothing counted yet: ECO206 with its missed Test 1 and no other mark would
// otherwise stand at 0 % under All five tests, the higher of a zero and nothing, though under Best four of five he has
// lost nothing (SPEC §20.86). With any real mark in, the higher grade wins as it always has.
const rankOf = s => (s.grade == null ? -1 : s.missedOnly ? -2 : s.grade)
export function standing(grading, scores, fill = null) {
  const out = grading.schemes.map(sch => ({ name: sch.name, ...schemeGrade(grading, sch, scores, fill) }))
  const best = out.reduce((a, b) => rankOf(b) > rankOf(a) ? b : a, out[0])
  return { schemes: out, best, letter: letterFor(best?.grade) }
}

// Points lost to missed marks as a reader says them: 1.9, not 1.875.
export const lostPts = n => String(Math.round(n * 10) / 10)

// The uniform score needed on everything not yet written to finish at `target`, under the best
// scheme. Bisection on the fill value, because best-of rules make the map non-linear.
export const OUT_OF_REACH = 'out-of-reach'
// A JSON-safe reading of neededFor: null = nothing marked yet, 'out-of-reach' = impossible, else the number.
export const neededForJson = (g, sc, t) => { const n = neededFor(g, sc, t); return n === Infinity ? OUT_OF_REACH : n }
export function neededFor(grading, scores, target) {
  const done = standing(grading, scores, 100).best?.grade   // a course with no schemes has no best; this used to throw
  if (done == null) return null
  // Infinity survives in memory but JSON.stringify turns it into null — the same value 'nothing written yet'
  // uses — so the hub could not tell "out of reach" from "no marks". Callers writing JSON use OUT_OF_REACH.
  if (done < target) return Infinity                       // not reachable even with 100 on the rest
  if (standing(grading, scores, 0).best.grade >= target) return 0
  let lo = 0, hi = 100
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (standing(grading, scores, mid).best.grade >= target) hi = mid; else lo = mid }
  return hi
}

// The grades every screen offers, and the hub's standing of a course: the one shape the morning's sync writes and the
// server recomputes on read, so the Home figure, Ask and the email say the same thing. `target` is the student's own
// (Hub/_marks.json): what he needs on the rest for it rides beside the three letters.
export const TARGETS = [['A-', 80], ['A', 85], ['A+', 90]]
export function courseStanding(grading, scores, target = null) {
  const st = standing(grading, scores)
  if (st.best?.grade == null) return null
  return { grade: st.best.grade, letter: st.letter, scheme: st.best.name, weightKnown: st.best.weightKnown,
    ...(st.best.bonus ? { bonus: st.best.bonus } : {}),   // the points of `grade` that are bonus, so a screen can say so (SPEC §20.126)
    need: Object.fromEntries(TARGETS.map(([l, t]) => [l, neededFor(grading, scores, t)])),
    ...(target != null ? { target: { pct: target, need: neededFor(grading, scores, target) } } : {}) }
}

// Marks he entered himself (Hub/_marks.json, SPEC §21.12): what never reaches Quercus — a publisher's homework, a
// participation mark kept on paper, a bonus. `mine` has the shape of `scores`. Quercus wins wherever it has a mark: an
// item it marked, a `many` component it holds any mark for. The typed one then counts for nothing and is listed in
// `overridden`, so the screen can say so; it stays on file until he forgets it. One exception (SPEC §20.132): in a series
// with a `count`, the zeros he entered are the ones he missed, and a mark Quercus posts for another says nothing about them.
// They count beside it, less the zeros Quercus lists itself, and never past the count.
// → { scores (Quercus's with his filled in), from: { [comp]: { [item | 'avg']: 'mine' } }, overridden: [..] }
export const markOf = v => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null)
export function manyOf(m) {
  const all = Array.isArray(m?.all) ? m.all.map(markOf).filter(x => x != null) : []
  if (all.length) return { avg: mean(all), all }
  const avg = markOf(m?.avg)
  return avg == null ? null : { avg }
}
export function withMine(grading, quercus, mine) {
  const scores = JSON.parse(JSON.stringify(quercus || {})), from = {}, overridden = []
  for (const comp of grading?.components || []) {
    const m = mine?.[comp.key], q = quercus?.[comp.key] || {}
    if (!m || typeof m !== 'object') continue
    if (comp.many) {
      const typed = manyOf(m)
      if (!typed) continue
      const qv = q.avg ?? (Array.isArray(q.all) && q.all.length ? mean(q.all) : null)
      if (qv != null) {
        const zero = x => x === 0, series = comp.count && typed.all && Array.isArray(q.all)
        const zeros = series ? typed.all.filter(zero).length : 0, rest = series ? typed.all.filter(x => x !== 0) : null
        const add = Math.min(zeros - (q.all || []).filter(zero).length, comp.count - (q.all || []).length)
        if (zeros && add > 0) { scores[comp.key] = manyOf({ all: [...q.all, ...Array(add).fill(0)] }); from[comp.key] = { avg: 'mine' } }
        if (!rest || rest.length) overridden.push({ comp: comp.key, item: 'avg', label: comp.label, mine: rest ? mean(rest) : typed.avg, quercus: qv, ...(zeros ? { zeros } : {}) })
        continue
      }
      scores[comp.key] = typed; from[comp.key] = { avg: 'mine' }
      continue
    }
    for (const it of comp.items || []) {
      const v = markOf(m[it.key]); if (v == null) continue
      if (q[it.key] != null) { if (Math.abs(q[it.key] - v) > 0.05) overridden.push({ comp: comp.key, item: it.key, label: it.label, mine: v, quercus: q[it.key] }); continue }
      scores[comp.key] ||= {}; scores[comp.key][it.key] = v
      from[comp.key] ||= {}; from[comp.key][it.key] = 'mine'
    }
  }
  return { scores, from, overridden }
}

// How much of the course has been written, in weight, under the best scheme.
export function progress(grading, scores) {
  const st = standing(grading, scores)
  const sch = grading.schemes.find(s => s.name === st.best?.name) || grading.schemes[0]
  const totalWeight = Object.values(sch.weights).reduce((a, b) => a + b, 0)
  return { written: st.best?.weightKnown || 0, total: totalWeight }
}

// Map Quercus assignments onto the model by each component's `match` regex; an item match uses
// the captured number ("Test 2" → t2), a `many` component averages everything that matches.
// A name may count in words: Quercus's "First In-Class Test" and "Second In-Class Test" are t1 and t2 (SPEC §20.114).
const ORDINALS = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5' }
export function scoresFromAssignments(grading, assignments) {
  const scores = {}
  for (const comp of grading.components) {
    const hits = assignments.filter(a => a.score != null && a.points && comp.match?.test(a.name))
    if (!hits.length) continue
    if (comp.many) { const all = hits.map(a => (100 * a.score) / a.points); scores[comp.key] = { avg: mean(all), all }; continue }
    scores[comp.key] = {}
    for (const a of hits) {
      // The number may be captured by the regex, or sit anywhere in the name when the alternative that matched has no group
      // (`/midterm|\btest\s*([1-3])\b/` matched "Midterm 1" and dropped it — review 2026-09-18).
      const n = comp.match.exec(a.name)?.[1] ?? /\b(\d{1,2})\b/.exec(a.name)?.[1] ?? ORDINALS[/\b(first|second|third|fourth|fifth)\b/i.exec(a.name)?.[1]?.toLowerCase()]
      const item = (n && comp.items.find(it => it.key.endsWith(n))) || (comp.items.length === 1 ? comp.items[0] : null)
      if (item) scores[comp.key][item.key] = (100 * a.score) / a.points
    }
  }
  return scores
}
