// Small pure helpers used by the main process: links, unread counts and the command bar.
import type { HistoryEntry, State, Suggestion, ViewInfo } from './types'
import { activeSpace, appIdOfView, internalPage, viewsInSpace } from './model'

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

export function decideOpen(url: string, disposition: string): OpenAction {
  let protocol: string
  try {
    protocol = new URL(url).protocol
  } catch {
    return 'deny'
  }
  if (protocol === 'mailto:' || protocol === 'tel:' || protocol === 'zoommtg:' || protocol === 'slack:') return 'external'
  if (protocol !== 'http:' && protocol !== 'https:' && url !== 'about:blank') return 'deny'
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
  history: HistoryEntry[],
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
    const appId = currentViewId ? appIdOfView(state, currentViewId) : undefined
    const seen = new Set<string>()
    for (const h of history) {
      if (seen.has(h.url)) continue
      const r = Math.max(score(h.title, q), score(h.url, q))
      if (r > 0) {
        seen.add(h.url)
        out.push({ s: { kind: 'history', target: h.url, title: h.title || h.url, subtitle: hostOf(h.url), appId }, rank: 10 + r })
      }
      if (seen.size >= limit) break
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

/** Pull an extension id out of a Chrome Web Store URL, or accept a bare id. */
export function extensionIdFrom(input: string): string | undefined {
  const m = input.trim().match(/(?:^|\/)([a-p]{32})(?:[/?#]|$)/)
  return m?.[1]
}
