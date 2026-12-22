// Small pure helpers used by the main process: links, unread counts and the command bar.
import type { HistoryEntry, State, Suggestion, ViewInfo } from './types'
import { activeSpace, appIdOfView, internalPage, viewsInSpace } from './model'
import { groupOf, groupsOf } from './layout'
import { canFill } from './split'
import { actionsFor } from './actions'

/** Where a typed phrase can be searched. `{q}` is replaced by the encoded phrase. */
export const SEARCH_ENGINES: { id: string; name: string; url: string }[] = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q={q}' },
  { id: 'amazon', name: 'Amazon', url: 'https://www.amazon.co.jp/s?k={q}' },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/results?search_query={q}' },
]

export function searchUrl(engineId: string, phrase: string): string | undefined {
  const e = SEARCH_ENGINES.find((x) => x.id === engineId)
  return e ? e.url.replace('{q}', encodeURIComponent(phrase.trim())) : undefined
}

/**
 * What to do when a page opens a link outside the current tab.
 * Arc keeps ordinary clicks in the same tab; only links that ask for a new tab add one.
 * Small popup windows (sign-in with Google and the like) stay real popups so `window.opener` works.
 */
export type OpenAction = 'tab' | 'popup' | 'external' | 'deny'

/** `extensionPage`: the link is from an extension's page to one of an installed extension, which it may open. */
export function decideOpen(url: string, disposition: string, extensionPage = false): OpenAction {
  let protocol: string
  try {
    protocol = new URL(url).protocol
  } catch {
    return 'deny'
  }
  if (protocol === 'mailto:' || protocol === 'tel:' || protocol === 'zoommtg:' || protocol === 'slack:') return 'external'
  if (protocol !== 'http:' && protocol !== 'https:' && url !== 'about:blank' && !(extensionPage && protocol === 'chrome-extension:')) return 'deny'
  if (disposition === 'new-window') return 'popup'
  return 'tab'
}

/** Read an unread count from a page title such as "(3) X" or "Inbox (12) - Gmail". */
export function unreadFromTitle(title: string): number {
  const m = title.match(/\((\d{1,5})\+?\)/)
  return m ? Number(m[1]) : 0
}

function score(text: string, query: string): number {
  const t = text.toLowerCase()
  const q = query.toLowerCase()
  if (!q) return 1
  if (t.startsWith(q)) return 3
  if (t.split(/[\s/.\-—|:]+/).some((w) => w.startsWith(q))) return 2
  if (t.includes(q)) return 1
  return 0
}

/**
 * Command bar suggestions: apps first, then open tabs, then the history of the current app.
 * A typed URL or phrase also offers to open or search it; where it opens is chosen next.
 */
export function suggest(
  state: State,
  views: Record<string, ViewInfo>,
  /** Visited pages; `appId` is the app whose login each was visited in (the current app's when missing). */
  history: (HistoryEntry & { appId?: string })[],
  query: string,
  currentViewId?: string,
  limit = 8,
): Suggestion[] {
  const q = query.trim()
  const out: { s: Suggestion; rank: number }[] = []
  const searches: Suggestion[] = []
  const space = activeSpace(state)
  const here = new Set(viewsInSpace(state, space))

  for (const app of Object.values(state.apps)) {
    const r = Math.max(score(app.name, q), score(app.url, q) - 1)
    if (r > 0) {
      out.push({
        s: { kind: 'app', target: app.id, title: app.name, subtitle: hostOf(views[app.id]?.url ?? app.url), favicon: app.favicon },
        rank: 30 + r + (here.has(app.id) ? 1 : 0),
      })
    }
  }
  for (const tab of Object.values(state.tabs)) {
    const info = views[tab.id]
    const title = info?.title || tab.title || tab.url
    const url = info?.url ?? tab.url
    const r = Math.max(score(title, q), score(url, q))
    if (r > 0 && tab.id !== currentViewId) {
      out.push({
        s: { kind: 'tab', target: tab.id, title, subtitle: hostOf(url), favicon: info?.favicon ?? tab.favicon },
        rank: 20 + r + (here.has(tab.id) ? 1 : 0),
      })
    }
  }
  if (q) {
    // The app and space actions, by their name or a keyword; only once something is typed.
    for (const a of actionsFor(state, currentViewId)) {
      const r = score(a.keywords, q)
      if (r > 0) out.push({ s: { kind: 'action', target: a.id, title: a.title, subtitle: '操作', glyph: a.glyph }, rank: 28 + r })
    }
    const appId = currentViewId ? appIdOfView(state, currentViewId) : undefined
    const seen = new Set<string>()
    for (const h of history) {
      if (seen.has(h.url)) continue
      const r = Math.max(score(h.title, q), score(h.url, q))
      if (r > 0) {
        seen.add(h.url)
        const from = h.appId ?? appId
        // The current app's pages first among history.
        out.push({ s: { kind: 'history', target: h.url, title: h.title || h.url, subtitle: hostOf(h.url), appId: from }, rank: 10 + r + (from === appId ? 0.5 : 0) })
      }
      if (seen.size >= Math.min(limit, 60)) break
    }
    if (looksLikeUrl(q)) {
      const inside = internalPage(q)
      out.push({ s: { kind: 'url', target: q, title: q, subtitle: inside ? 'Orbit の設定' : 'URL を開く', appId }, rank: 25 })
    } else {
      // Anything else can be searched, and then opened wherever you choose (Switchbar style).
      for (const e of SEARCH_ENGINES) {
        searches.push({ kind: 'search', target: searchUrl(e.id, q)!, title: `「${q}」を ${e.name} で検索`, subtitle: e.name, appId })
      }
    }
  }
  // Searches come last and always have room.
  return [
    ...out
      .sort((a, b) => b.rank - a.rank)
      .slice(0, Math.max(0, limit - searches.length))
      .map((x) => x.s),
    ...searches,
  ]
}

/**
 * What can go in an empty pane: the space's other Split Views first (to go to instead), then its apps and tabs that
 * are not in one, then pages and searches to open right there.
 */
export function suggestForPane(state: State, views: Record<string, ViewInfo>, history: (HistoryEntry & { appId?: string })[], query: string, pane: string, limit = 8): Suggestion[] {
  const q = query.trim()
  const space = activeSpace(state)
  const nameOf = (id: string) => state.apps[id]?.name ?? (views[id]?.title || state.tabs[id]?.title || hostOf(state.tabs[id]?.url ?? ''))
  const urlOf = (id: string) => views[id]?.url ?? state.apps[id]?.url ?? state.tabs[id]?.url ?? ''
  const groups: Suggestion[] = groupsOf(space)
    .filter((g) => !g.panes.some((p) => p.view === pane) && g.panes.some((p) => score(nameOf(p.view), q) > 0 || score(urlOf(p.view), q) > 0))
    .map((g) => ({
      kind: 'group',
      target: g.id,
      title: g.panes.map((p) => nameOf(p.view)).join('　'),
      subtitle: 'Split View に切り替え',
      icons: g.panes.map((p) => ({ favicon: views[p.view]?.favicon ?? state.apps[p.view]?.favicon ?? state.tabs[p.view]?.favicon, label: nameOf(p.view) })),
    }))
  const free = new Set(viewsInSpace(state, space).filter((v) => !groupOf(space, v) && canFill(state, pane, v)))
  const all = suggest(state, views, history, query, pane, Infinity)
  const searches = all.filter((s) => s.kind === 'search')
  const rest = all.filter((s) => (s.kind === 'app' || s.kind === 'tab' ? free.has(s.target) : s.kind === 'history' || (s.kind === 'url' && !internalPage(s.target))))
  return [...[...groups, ...rest].slice(0, Math.max(1, limit - searches.length)), ...searches]
}

/** A URL as people type it: no scheme, no www., no trailing slash. */
function bareUrl(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '')
}

/**
 * Inline completion for the command bar, like Arc: the rest of what the first suggestion would fill in.
 * Returns the whole completed text (starting with exactly what was typed), or undefined when there is none.
 */
export function completionFor(query: string, first: Suggestion | undefined): string | undefined {
  if (!query || !first || /\s$/.test(query)) return undefined
  const candidates: string[] = []
  if (first.kind === 'app' || first.kind === 'tab') candidates.push(first.subtitle, first.title)
  else if (first.kind === 'history') candidates.push(hostOf(first.target), bareUrl(first.target))
  // Actions are not completed: their titles are not what finds them.
  const q = query.toLowerCase()
  for (const c of candidates) {
    if (c && c.length > query.length && c.toLowerCase().startsWith(q)) return query + c.slice(query.length)
  }
  return undefined
}

export function looksLikeUrl(text: string): boolean {
  if (/\s/.test(text)) return false
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^[^/]+\.[a-z]{2,}(\/.*)?$/i.test(text) || /^localhost(:\d+)?/.test(text)
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Whether clicking an app that is already shown should take it back home (Arc does this when you have wandered off). */
export function shouldGoHome(homeUrl: string, currentUrl: string | undefined): boolean {
  if (!currentUrl) return false
  try {
    const home = new URL(homeUrl)
    const now = new URL(currentUrl)
    return home.origin !== now.origin
  } catch {
    return false
  }
}

/**
 * Whether an app has wandered off its home: `landing` is where its registered URL ended up after redirects
 * (Gmail's / becomes /mail/u/0/#inbox), so a redirect alone never counts as leaving.
 */
export function isAwayFromHome(landing: string | undefined, current: string | undefined): boolean {
  if (!landing || !current) return false
  const tidy = (u: string) => u.replace(/\/+(?=$|[?#])/, '')
  return tidy(landing) !== tidy(current)
}

/** Pull an extension id out of a Chrome Web Store URL, or accept a bare id. */
export function extensionIdFrom(input: string): string | undefined {
  const m = input.trim().match(/(?:^|\/)([a-p]{32})(?:[/?#]|$)/)
  return m?.[1]
}

/** A two-finger swipe across the sidebar, followed from wheel events (momentum included). */
export interface Swipe {
  /** Sideways distance so far in this gesture. */
  x: number
  /** Time of the last sideways event. */
  t: number
  /** The gesture already changed space: the rest of it (its momentum too) is ignored. */
  done: boolean
}

export const SWIPE_DISTANCE = 120
/** A pause this long ends a gesture; momentum keeps sending events, so it stays one gesture. */
export const SWIPE_IDLE_MS = 250

export const newSwipe = (): Swipe => ({ x: 0, t: 0, done: false })

/** One sideways wheel event: at most one space change per gesture, in the direction it first went past the threshold. */
export function swipeStep(s: Swipe, deltaX: number, now: number): { swipe: Swipe; shift?: 1 | -1 } {
  const fresh = now - s.t > SWIPE_IDLE_MS
  const cur: Swipe = fresh ? { x: 0, t: now, done: false } : { ...s, t: now }
  if (cur.done) return { swipe: cur }
  cur.x += deltaX
  if (Math.abs(cur.x) > SWIPE_DISTANCE) return { swipe: { ...cur, done: true }, shift: cur.x > 0 ? 1 : -1 }
  return { swipe: cur }
}
