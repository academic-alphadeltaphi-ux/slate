// The window says what is in front (SPEC §20.79): course · week · page, a ▶ while a recording plays, and a ✎ for two
// minutes after a page is saved. Helper's activity logger reads it (Accessibility, the window's title; the title bar
// itself is hidden) to tell which course, week and study guide the student is on and whether he is working in it. Pure, so
// scripts/test-title.mjs checks it without a window. The print overlay keeps the edition's name, the print and export
// windows their own title (PrintView), so a saved PDF is named as before.
export const EDIT_WINDOW = 2 * 60 * 1000

const SCREENS = { home: 'Home', todo: 'To do', work: "Today's work", study: 'Study time', notes: 'My notes', library: 'Library' }
const weekLabel = s => /^Week \d+/.exec(s || '')?.[0] || null

// "ECO 206Y1/Fall 2026/Week 3 (Sep 21)/Study sheets/Session 3 … study guide v2.md" → "ECO206 · Week 3 · <its title>"
export function placeLabel({ screen = null, path = null, title = null, courses = [] } = {}) {
  const code = key => courses.find(c => c.key === key)?.code || key
  if (typeof screen === 'string') {
    if (SCREENS[screen]) return SCREENS[screen]
    if (screen.startsWith('course:')) return code(screen.slice(7))
    if (screen.startsWith('week:')) { const [key, , week] = screen.slice(5).split('/'); return [code(key), weekLabel(week) || week].filter(Boolean).join(' · ') }
    return null
  }
  if (!path) return null
  const parts = path.split('/')
  const course = courses.some(c => c.key === parts[0]) ? code(parts[0]) : null
  const week = course ? parts.slice(1, -1).map(weekLabel).find(Boolean) : null
  return [course, week, title || parts[parts.length - 1].replace(/\.md$/, '')].filter(Boolean).join(' · ')
}

export function windowTitle({ app = 'slate', playing = false, writing = false, ...place } = {}) {
  const label = placeLabel(place)
  return `${playing ? '▶ ' : ''}${writing ? '✎ ' : ''}${label ? `${label} — ` : ''}${app}`
}
