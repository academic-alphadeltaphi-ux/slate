// Topics he flagged for review (SPEC §21.13), and the tests they reach. A week's flags are { week, topics: [{ id, topic,
// note, at }] } under a course and a week number (Hub/_review.json, scripts/lib/review.mjs); a test reaches the weeks of
// its coverage window (src/calendar.js coverageWindow → `window.weeks`), so a topic flagged in Week 3 rides on every test
// that covers Week 3 — on its row in To do and on Home, on the course's Next test card, in the morning's review task.

const cutTo = (s, max) => (s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s)
// "IS-LM (the derivations), Phillips curve" — a week's topics in one clause; a topic of null is the week as a whole
export const topicsLine = (topics, cut = 60) => (topics || []).map(t => (t.topic ? (t.note ? `${t.topic} (${cutTo(t.note, cut)})` : t.topic) : t.note ? cutTo(t.note, cut) : 'the whole week')).join(', ')

// review: { [courseKey]: { [n]: { week, topics } } } → the flagged weeks a test's window holds, in week order
export function flaggedIn(review, courseKey, window) {
  const f = review?.[courseKey]
  if (!f || !Array.isArray(window?.weeks)) return []
  return window.weeks.filter(n => f[n]?.topics?.length).map(n => ({ n, ...f[n] }))
}
// "Week 3: IS-LM (the derivations), Phillips curve; Week 5: supply shocks" — for the line under a test's title
export const reviewText = flags => flags.map(f => `Week ${f.n}: ${topicsLine(f.topics)}`).join('; ')

// A trial flag is not a topic (SPEC §20.78). The night the dialog shipped (2026-09-30) it was tried with "test", "okk" and
// "rerrr" / "efrzzr"; a month on, the morning made two of them ECO206 review tasks due before Test 1. A flag is a trial
// when every word of its topic and of its note is a placeholder or a keyboard mash; one real word anywhere keeps it, and a
// topic of null with no note is the whole week, never a trial. An upper-case word is an acronym (GDP, PPF, MRS), never a mash.
const PLACEHOLDERS = new Set(['test', 'tests', 'testing', 'tester', 'testtest', 'tst', 'essai', 'asdf', 'asdfg', 'asdfgh', 'qwerty', 'azerty', 'foo', 'bar', 'baz', 'blah', 'bla', 'lol', 'ok', 'okay', 'k', 'kk', 'hi', 'hey', 'hello', 'yo', 'x', 'xx', 'xxx', 'aaa', 'abc', 'abcd', 'todo', 'tbd', 'na', 'none', 'null', '123', '1234'])
export function trialWord(raw) {
  const s = String(raw ?? ''), w = s.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
  if (!w) return true   // punctuation alone
  if (PLACEHOLDERS.has(w) || /^o+k+(a+y+)?$/.test(w)) return true
  if (s !== s.toLowerCase() || !/^[a-z]+$/.test(w)) return false
  return /([a-z])\1\1/.test(w)                                          // rerrr, okkk, zzz
    || (w.length >= 4 && !/[aeiouy]/.test(w))                           // sdfg — no vowel at all
    || /[bcdfghjklmnpqrstvwxz]{5}/.test(w)                              // efrzzr — five consonants in a row
}
const trialText = s => { const words = String(s ?? '').trim().split(/\s+/).filter(Boolean); return words.length > 0 && words.every(trialWord) }
export const isTrialFlag = t => { const parts = [t?.topic, t?.note].filter(x => String(x ?? '').trim()); return parts.length > 0 && parts.every(trialText) }
