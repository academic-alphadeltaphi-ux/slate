import { useEffect, useMemo, useState } from 'react'
import { api } from '../api.js'
import { torontoToday } from '../toronto.js'
import { addDays } from '../calendar.js'
import { KINDS, shape, sumByDay, periodOf, isCurrent, shift, streaks, inPeriod, total, perCourse, monthWeeks, before, pace, monthName, mondayOf } from '../studyPeriods.js'
import '../styles/study.css'

// Study time (SPEC §20.81): what Latent measured, read off the History cards he screenshots. the student chose this look from
// four mockups on 2026-10-28 — Latent's own black and gold, rings toward his weekly goal — so this one screen leaves
// Slate's marble on purpose. One switch decides everything on it: a day, a week, a month or all time, and ‹ › to move.
// The ring is the period against its share of the goal; beside it the period's parts (hours of the day, days of the
// week or month, weeks of all time — each a way into the shorter view); then the records, the courses, one panel that
// suits the period (Plan vs Latent for a day, the pace for a week, the month's weeks, the term's course weeks), and the
// sessions, one line each.
export const hm = s => { const t = Math.round(s / 60), h = Math.floor(t / 60), m = t % 60; return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min` }
const hs = s => { const t = Math.round(s / 60), h = Math.floor(t / 60), m = t % 60; return h ? `${h}h${String(m).padStart(2, '0')}` : `${m}m` }
const fmt = (iso, o) => new Date(iso + 'T12:00:00').toLocaleDateString('en-CA', o)
const short = iso => fmt(iso, { month: 'short', day: 'numeric' })
const sure = s => ['caption', 'student'].includes(s.courseFrom) && ['caption', 'nearest', 'student'].includes(s.weekFrom)
const GUESS = { nearest: 'from the session next to it', plan: 'from that day’s plan', calendar: 'the calendar week' }
const remember = (k, v) => { try { v === undefined ? (v = localStorage.getItem(k)) : localStorage.setItem(k, v) } catch { } return v }

function Ring({ frac, size, stroke, children, title }) {
  const r = (size - stroke) / 2, C = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac || 0))
  return (
    <span className="st-ring" style={{ width: size, height: size }} title={title}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" className="st-ring-bg" strokeWidth={stroke} />
        {f > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" className="st-ring-fg" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${C * f} ${C}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />}
      </svg>
      {children}
    </span>
  )
}

export default function StudyTime({ onOpenWeek }) {
  const today = torontoToday()
  const [d, setD] = useState(null), [err, setErr] = useState(null), [fixing, setFixing] = useState(null), [every, setEvery] = useState(false), [goalAt, setGoalAt] = useState(null)
  const [kind, setKindRaw] = useState(() => (KINDS.includes(remember('slate.study.view')) ? remember('slate.study.view') : 'week'))
  const [anchor, setAnchor] = useState(today)
  const setKind = k => { setKindRaw(k); remember('slate.study.view', k); setEvery(false) }
  const go = (k, a) => { setKind(k); setAnchor(a) }
  useEffect(() => { api.studyTime().then(setD, e => setErr(e.message)) }, [])
  const S = useMemo(() => (d ? shape(d.sessions, d.courses) : []), [d])
  const byDay = useMemo(() => sumByDay(S), [S])
  if (err && !d) return <div className="home study"><p className="st-empty">Could not read your study time: {err}</p></div>
  if (!d) return <div className="home study"><p className="st-empty">Reading your sessions…</p></div>

  const goalW = d.goalWeekS || 25 * 3600
  const P = periodOf(kind, anchor, { today, first: S[0]?.day, goalWeekS: goalW })
  const cur = isCurrent(P, today)
  const ss = inPeriod(S, P), tot = total(ss), per = perCourse(ss)
  const st = streaks(byDay, today), bf = before(kind, P, byDay, today)
  const title = kind === 'day' ? (anchor === today ? 'Today' : fmt(anchor, { weekday: 'long' })) : kind === 'week' ? (cur ? 'This week' : `Week of ${short(P.from)}`) : kind === 'month' ? monthName(P.from) : 'All time'
  const navLabel = kind === 'day' ? fmt(anchor, { weekday: 'long', month: 'long', day: 'numeric' }) : kind === 'week' ? `${short(P.from)} – ${short(P.to)}` : kind === 'month' ? `${monthName(P.from)} ${P.from.slice(0, 4)}` : `Since ${short(P.from)}`
  const prev = shift(kind, anchor, -1, today), next = shift(kind, anchor, 1, today)
  const longest = ss.reduce((a, s) => (!a || s.latentS > a.latentS ? s : a), null)
  const bestDay = Object.entries(byDay).filter(([x]) => x >= P.from && x <= P.to).sort((a, b) => b[1] - a[1])[0]
  const daily = goalW / 7
  const courseKeys = Object.keys(d.courses)
  const unit = kind === 'all' ? 'in all' : kind === 'day' ? (cur ? 'today' : short(anchor)) : kind === 'week' ? (cur ? 'this week' : 'that week') : (cur ? 'this month' : monthName(P.from))
  const guesses = S.filter(s => !sure(s) && !s.confirmedAt).length
  const answer = async (s, a) => { try { setD(await api.setStudyTime(s.id, a)); setFixing(null) } catch (e) { setErr(e.message) } }
  const saveGoal = async h => { try { setD(await api.setStudyGoal(h)); setGoalAt(null); setErr(null) } catch (e) { setErr(e.message) } }
  const goalForm = <GoalForm hours={goalW / 3600} onSave={saveGoal} onCancel={() => setGoalAt(null)} />

  // beside the ring: the period's parts, each a way into the shorter view
  let parts
  if (kind === 'day') parts = <>
    <span className="st-cap">Hour by hour</span>
    <div className="st-dayline"><span>{[6, 12, 18].map(h => <u key={h} style={{ left: `${h / 24 * 100}%` }} />)}
      {ss.map(s => <em key={s.id} style={{ left: `${s.a / 1440 * 100}%`, width: `${(Math.min(s.b, 1440) - s.a) / 1440 * 100}%` }} title={`${s.from}–${s.to} · ${hm(s.latentS)}`}>{s.b - s.a > 50 ? hs(s.latentS) : ''}</em>)}</span>
      <div>{['00', '06', '12', '18', '24'].map(x => <i key={x}>{x}</i>)}</div></div></>
  else if (kind === 'week') parts = <>
    <span className="st-cap">Every day</span>
    <div className="st-days">{Array.from({ length: 7 }, (_, i) => addDays(P.from, i)).map(x => (
      <button key={x} className={'st-part' + (x === today ? ' today' : '') + (x > today ? ' future' : '')} disabled={x > today} onClick={() => go('day', x)} title={`${fmt(x, { weekday: 'long', month: 'short', day: 'numeric' })}: ${byDay[x] ? hm(byDay[x]) : 'nothing'}`}>
        <Ring frac={(byDay[x] || 0) / daily} size={62} stroke={7} /><b>{byDay[x] ? hs(byDay[x]) : '—'}</b>{fmt(x, { weekday: 'short' })}</button>))}</div></>
  else if (kind === 'month') {
    const lead = (new Date(P.from + 'T12:00:00').getDay() + 6) % 7, cells = []
    for (let x = P.from; x <= P.to; x = addDays(x, 1)) cells.push(x)
    parts = <>
      <span className="st-cap">Every day</span>
      <div className="st-month">{['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x, i) => <i key={i}>{x}</i>)}{Array.from({ length: lead }, (_, i) => <span key={'l' + i} />)}
        {cells.map(x => <button key={x} className={'st-part' + (x === today ? ' today' : '')} disabled={x > today} onClick={() => go('day', x)} title={`${fmt(x, { weekday: 'long', month: 'short', day: 'numeric' })}: ${byDay[x] ? hm(byDay[x]) : 'nothing'}`}>
          <Ring frac={(byDay[x] || 0) / daily} size={30} stroke={4} />{Number(x.slice(8))}</button>)}</div></>
  } else {
    const ws = []
    for (let m = mondayOf(P.from); m <= today; m = addDays(m, 7)) ws.push(m)
    parts = <>
      <span className="st-cap">Every week</span>
      <div className="st-weeks-r">{ws.map(m => { const s = Object.entries(byDay).filter(([x]) => x >= m && x <= addDays(m, 6)).reduce((a, [, v]) => a + v, 0); return (
        <button key={m} className={'st-part' + (m === mondayOf(today) ? ' today' : '')} onClick={() => go('week', m)} title={`Week of ${short(m)}: ${hm(s)}`}>
          <Ring frac={s / goalW} size={62} stroke={7} /><b>{s ? hs(s) : '—'}</b>{short(m)}</button>) })}</div></>
  }

  // the panel that suits the period
  const maxPer = Math.max(1, ...Object.values(per))
  const coursesPanel = (
    <div className="st-panel"><span className="st-cap">Courses · {unit}</span>
      <div className="st-cbars">{courseKeys.map(k => (
        <div key={k}>{d.courses[k].code}<span><i style={{ width: `${Math.round((per[k] || 0) / maxPer * 100)}%` }} /></span><b className={per[k] ? '' : 'none'}>{per[k] ? hs(per[k]) : '—'}</b></div>))}</div></div>)
  let side
  if (kind === 'day') {
    const plan = d.planned?.[anchor] || null
    const rows = courseKeys.map(k => ({ k, p: (plan?.[k] || 0) * 60, s: per[k] || 0 })).filter(r => r.p || r.s)
    const mx = Math.max(1, ...rows.flatMap(r => [r.p, r.s]))
    side = (
      <div className="st-panel wide"><span className="st-cap">{plan ? 'Plan vs Latent' : 'Courses'} · {unit}</span>
        {!rows.length ? <p className="st-none">Nothing planned and nothing recorded.</p> : <div className="st-pvl">{rows.map(r => (
          <div key={r.k}>{d.courses[r.k].code}<span>{plan && (r.p ? <u style={{ width: `${Math.round(r.p / mx * 100)}%` }} /> : <i className="st-gap" />)}{r.s ? <s style={{ width: `${Math.round(r.s / mx * 100)}%` }} /> : <i className="st-gap" />}</span>
            <b>{r.s ? hs(r.s) : '—'}{plan && <small>planned {r.p ? hs(r.p) : '—'}</small>}</b></div>))}</div>}
        {plan ? <div className="st-legend"><span><i className="plan" />Slate’s plan</span><span><i />Latent</span></div> : rows.length > 0 && <p className="st-none">Slate kept no plan for this day.</p>}
      </div>)
  } else if (kind === 'week') {
    const pc = pace(P, byDay, today, goalW)
    const W = 520, H = 170, L = 30, B = 22, T = 10, top = Math.max(goalW, pc.total) / 3600
    const x = i => L + i * (W - L - 8) / 7, y = h => H - B - h / top * (H - B - T)
    const last = pc.points[pc.points.length - 1]
    const ticks = Array.from({ length: 6 }, (_, i) => Math.round(top * i / 5))
    side = (
      <div className="st-panel"><span className="st-cap">Pace to {hs(goalW).replace(/h00$/, ' h')}</span>
        <svg className="st-pace" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Your running total against an even pace to the goal">
          {ticks.map(h => <g key={h}><line x1={L} x2={W - 8} y1={y(h)} y2={y(h)} className="st-grid" /><text x={L - 7} y={y(h) + 4} textAnchor="end">{h}</text></g>)}
          {pc.days.map((x0, i) => <text key={x0} x={x(i + 1)} y={H - 5} textAnchor="middle" className={x0 === today ? 'today' : ''}>{fmt(x0, { weekday: 'narrow' })}</text>)}
          <line x1={x(0)} y1={y(0)} x2={x(7)} y2={y(goalW / 3600)} className="st-even" />
          <polyline points={pc.points.map(p => `${x(p.i)},${y(p.s / 3600)}`).join(' ')} className="st-you" />
          {cur && <line x1={x(last.i)} y1={y(last.s / 3600)} x2={x(7)} y2={y(goalW / 3600)} className="st-togo" />}
          <circle cx={x(last.i)} cy={y(last.s / 3600)} r="5" className="st-dot" />
        </svg>
        <div className="st-legend"><span><i />you</span><span><i className="even" />even pace</span></div>
        <p className="st-pace-note">{pc.behind > 0 ? <><b>{hs(pc.behind)}</b> behind an even pace. </> : pc.ahead > 0 ? <><b>{hs(pc.ahead)}</b> ahead of an even pace. </> : null}
          {cur && pc.left > 0 && pc.total < goalW ? <>{hs(goalW - pc.total)} to go: <b>{hs(pc.perDay)}</b> a day for {pc.left} {pc.left === 1 ? 'day' : 'days'}.</> : pc.total >= goalW ? 'Goal reached.' : `${hm(pc.total)} of ${hm(goalW)}.`}</p>
      </div>)
  } else if (kind === 'month') {
    const mw = monthWeeks(ss, P), mx = Math.max(1, ...mw.flatMap(w => Object.values(w.byCourse)))
    side = (
      <div className="st-panel"><span className="st-cap">Courses by week · {monthName(P.from)}</span>
        <div className="st-mx" style={{ gridTemplateColumns: `62px repeat(${mw.length}, 1fr)` }}>
          <span />{mw.map(w => <i key={w.monday} className="h">{short(w.from)}</i>)}
          {courseKeys.map(k => [<span key={k} className="code">{d.courses[k].code}</span>, ...mw.map(w => { const v = w.byCourse[k]; return <b key={k + w.monday} style={v ? { '--a': 0.35 + 0.65 * v / mx } : null} className={v ? 'on' : ''} title={v ? `${d.courses[k].code}, ${short(w.from)}–${short(w.to)}: ${hm(v)}` : ''}>{v ? hs(v) : ''}</b> })])}
        </div></div>)
  } else {
    const n = Math.max(13, ...S.map(s => s.weekTo || s.week || 0)), mx = Math.max(1, ...Object.values(d.totals.byWeek).flatMap(w => Object.values(w)))
    side = (
      <div className="st-panel"><span className="st-cap">Course weeks</span>
        <div className="st-mx" style={{ gridTemplateColumns: `62px repeat(${n}, 1fr)` }}>
          <span />{Array.from({ length: n }, (_, i) => <i key={i} className="h">{i + 1}</i>)}
          {courseKeys.map(k => [<span key={k} className="code">{d.courses[k].code}</span>, ...Array.from({ length: n }, (_, i) => { const v = d.totals.byWeek[k]?.[i + 1], wk = d.courses[k].weeks?.[i + 1]; return (
            <b key={k + i} style={v ? { '--a': 0.35 + 0.65 * v / mx } : null} className={(v ? 'on' : '') + (wk ? ' link' : '')} onClick={wk ? () => onOpenWeek(wk.path) : undefined} title={v ? `${d.courses[k].code} Week ${i + 1}: ${hm(v)}` : ''}>{v ? Math.round(v / 3600) + 'h' : ''}</b>) })])}
        </div></div>)
  }

  const rows = [...ss].reverse(), shown = every ? rows : rows.slice(0, 8)
  return (
    <div className="home study">
      <div className="st-top">
        <div><span className="st-cap">Study time</span><h1>{title}<i>.</i></h1></div>
        <div className="st-controls">
          <div className="st-seg" role="tablist">{KINDS.map(k => <button key={k} role="tab" aria-selected={k === kind} className={k === kind ? 'on' : ''} onClick={() => { setKind(k); setAnchor(today) }}>{k === 'all' ? 'All time' : k[0].toUpperCase() + k.slice(1)}</button>)}</div>
          <div className="st-nav">
            <button disabled={!prev} onClick={() => setAnchor(prev)} title="Before" aria-label="Before">‹</button><b>{navLabel}</b>
            <button disabled={!next} onClick={() => setAnchor(next)} title="After" aria-label="After">›</button>
            {kind !== 'all' && !cur && <button className="st-today" onClick={() => setAnchor(today)}>Today</button>}
          </div>
        </div>
      </div>
      {err && <p className="st-err">{err}</p>}
      {!S.length ? <p className="st-empty">Screenshot a session’s card on Latent’s History screen and put it in the “latent screenshots” folder on your Desktop; the morning picks it up.</p> : <>
        <div className="st-hero">
          <Ring frac={P.goal ? tot / P.goal : 1} size={280} stroke={17}>
            <span className="st-center"><b>{tot ? hs(tot).replace('h', 'h ') + (tot >= 3600 ? 'm' : '') : '0m'}</b>
              {P.goal ? (goalAt === 'ring' ? goalForm : <button className="st-goal-b" onClick={() => setGoalAt('ring')} title={`Your goal: ${hm(goalW).replace(/ 00$/, '')} a week. Change it`}>of {hs(P.goal).replace(/h00$/, 'h')}</button>) : <small>since {short(P.from)}</small>}</span>
          </Ring>
          <div className="st-hero-right">
            {parts}
            <div className="st-stats">
              <div><small>Streak</small><b>{st.cur} {st.cur === 1 ? 'day' : 'days'}</b><span>best {st.best}</span></div>
              <div><small>Longest</small><b>{longest ? hs(longest.latentS) : '—'}</b><span>{longest ? short(longest.day) : ''}</span></div>
              {kind === 'day'
                ? <div><small>Sessions</small><b>{ss.length}</b><span>{ss.length ? `avg ${hs(tot / ss.length)}` : ''}</span></div>
                : <div><small>Best day</small><b>{bestDay ? hs(bestDay[1]) : '—'}</b><span>{bestDay ? short(bestDay[0]) : ''}</span></div>}
              <div><small>{bf.label}</small><b>{bf.s ? hs(bf.s) : '—'}</b><span>{kind === 'week' && bf.sameDay != null ? `${hs(bf.sameDay)} by ${fmt(today, { weekday: 'short' })}` : kind === 'day' ? fmt(bf.note, { weekday: 'short' }) : kind === 'month' ? monthName(bf.note) : kind === 'all' ? `over ${bf.weeks} ${bf.weeks === 1 ? 'week' : 'weeks'}` : ''}</span></div>
            </div>
          </div>
        </div>
        <div className={'st-two' + (kind === 'day' ? ' one' : '')}>{kind !== 'day' && coursesPanel}{side}</div>
        <span className="st-cap">Sessions · {ss.length}{guesses > 0 && <em className="st-guesses"> · {guesses} {guesses === 1 ? 'needs' : 'need'} a course or a week</em>}</span>
        <div className="st-rows">
          {!ss.length && <p className="st-none">No session {unit === 'in all' ? 'yet' : unit}.</p>}
          {shown.map(s => {
            const guess = !sure(s) && !s.confirmedAt, wk = d.courses[s.courseKey]?.weeks?.[s.week]
            return (
              <div key={s.id} className={'st-row' + (guess ? ' guess' : '')}>
                <span>{fmt(s.day, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                <code>{s.from} – {s.to}{!s.zoneSure && <i title="Recorded while travelling: the time zone is not certain"> ~</i>}</code>
                <button className="st-chip" disabled={!wk} onClick={() => wk && onOpenWeek(wk.path)} title={guess ? `Slate's guess${GUESS[s.courseFrom] ? ', ' + GUESS[s.courseFrom] : ''}: Helper asks you once a day` : wk ? `Open ${s.code} Week ${s.week}` : ''}>
                  {s.code || 'No course'}{s.week ? ` W${s.week}${s.weekTo > s.week ? '–' + s.weekTo : ''}` : ''}{guess ? ' ?' : ''}</button>
                <em>{s.caption || '—'}</em>
                <b>{hs(s.latentS)}</b>
                {guess && (fixing === s.id
                  ? <Fix s={s} courses={d.courses} onDone={a => answer(s, a)} onCancel={() => setFixing(null)} />
                  : <span className="st-fix-b"><button disabled={!s.courseKey} onClick={() => answer(s, { ok: true })}>Right</button><button onClick={() => setFixing(s.id)}>Change</button></span>)}
              </div>)
          })}
        </div>
        {rows.length > 8 && <button className="st-more" onClick={() => setEvery(!every)}>{every ? 'Fewer' : `All ${rows.length} sessions`} ›</button>}
        <div className="st-last">{d.lastPickup && <>Read from Latent {short(d.lastPickup.slice(0, 10))} at {d.lastPickup.slice(11, 16)} · </>}{goalAt === 'foot' ? goalForm : <>goal {hm(goalW).replace(/ 00$/, '')} a week · <button className="st-goal-b inline" onClick={() => setGoalAt('foot')}>change</button></>}</div>
      </>}
    </div>
  )
}

function Fix({ s, courses, onDone, onCancel }) {
  const [course, setCourse] = useState(s.courseKey || Object.keys(courses)[0]), [week, setWeek] = useState(s.week ? (s.weekTo > s.week ? `${s.week}-${s.weekTo}` : String(s.week)) : '')
  return (
    <form className="st-fix" onSubmit={e => { e.preventDefault(); onDone({ course, week: String(week).trim() || null }) }}>
      <select value={course} onChange={e => setCourse(e.target.value)}>{Object.entries(courses).map(([k, c]) => <option key={k} value={k}>{c.code}</option>)}</select>
      <input type="text" inputMode="numeric" pattern="\d{1,2}([-–]\d{1,2})?" title="A week (3) or a range (2-3)" placeholder="Week" value={week} onFocus={e => e.target.select()} onChange={e => setWeek(e.target.value)} />
      <button type="submit" disabled={!week}>Save</button>
      <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
    </form>
  )
}

// his weekly goal, from the screen: hours a week, half hours allowed; Enter saves, Escape leaves it
function GoalForm({ hours, onSave, onCancel }) {
  const [h, setH] = useState(String(hours))
  const n = Number(h), ok = n >= 1 && n <= 120
  return (
    <form className="st-goal" onSubmit={e => { e.preventDefault(); if (ok) onSave(n) }} onKeyDown={e => { if (e.key === 'Escape') onCancel() }}>
      <label>Weekly goal <input type="number" min="1" max="120" step="0.5" value={h} autoFocus onFocus={e => e.target.select()} onChange={e => setH(e.target.value)} /> h</label>
      {ok && <small>{hm(n * 3600 / 7)} a day</small>}
      <span><button type="submit" disabled={!ok}>Save</button><button type="button" className="ghost" onClick={onCancel}>Cancel</button></span>
    </form>
  )
}
