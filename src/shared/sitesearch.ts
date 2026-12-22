// Searching a site straight from the command bar, like Arc: type its name, press Tab, type what to look for.
import type { OpenTarget, State, Suggestion } from './types'
import { activeSpace, appIdOfView, loginApp, viewsInSpace } from './model'
import { hostOf, SEARCH_ENGINES } from './logic'

export interface SearchSite {
  id: string
  name: string
  /** Without "www."; pages on other hosts of the same company are not this site. */
  host: string
  /** The site's colour, and what is readable on it. */
  color: string
  on: string
  /** Other things people type for it. */
  words: string[]
  /** Its results page: `{q}` is replaced by the encoded phrase. */
  url: string
}

const engine = (id: string): string => SEARCH_ENGINES.find((e) => e.id === id)!.url

/** Which comes first matters only when the typed text fits several and no suggestion settles it. */
export const SEARCH_SITES: SearchSite[] = [
  { id: 'youtube', name: 'YouTube', host: 'youtube.com', color: '#ff0000', on: '#fff', words: ['yt', 'ユーチューブ', 'ようつべ'], url: engine('youtube') },
  { id: 'amazon', name: 'Amazon', host: 'amazon.co.jp', color: '#ff9900', on: '#1a1a1a', words: ['アマゾン'], url: engine('amazon') },
  { id: 'google', name: 'Google', host: 'google.com', color: '#1a73e8', on: '#fff', words: ['グーグル'], url: engine('google') },
  { id: 'github', name: 'GitHub', host: 'github.com', color: '#24292f', on: '#fff', words: ['ギットハブ'], url: 'https://github.com/search?q={q}' },
  { id: 'x', name: 'X', host: 'x.com', color: '#000000', on: '#fff', words: ['twitter', 'ツイッター'], url: 'https://x.com/search?q={q}' },
  { id: 'gmail', name: 'Gmail', host: 'mail.google.com', color: '#d93025', on: '#fff', words: ['gmail.com', 'ジーメール'], url: 'https://mail.google.com/mail/#search/{q}' },
]

const siteOfHost = (host: string): SearchSite | undefined => SEARCH_SITES.find((s) => s.host === host)

/** The site a suggestion leads to. */
function siteOfSuggestion(s: Suggestion | undefined): SearchSite | undefined {
  // An app, a tab and a page from history all carry their host.
  return s && (s.kind === 'app' || s.kind === 'tab' || s.kind === 'history') ? siteOfHost(s.subtitle) : undefined
}

/**
 * The site Tab would search: one whose name, address or nickname starts with the typed text.
 * The chosen suggestion settles it when several do ("g"), and one you moved to counts whatever was typed.
 */
export function siteFor(query: string, picked?: Suggestion, moved = false): SearchSite | undefined {
  const q = query.trim().toLowerCase()
  if (!q) return undefined
  const row = siteOfSuggestion(picked)
  if (moved && row) return row
  const named = SEARCH_SITES.filter((s) => [s.name, s.host, ...s.words].some((w) => w.toLowerCase().startsWith(q)))
  return named.find((s) => s === row) ?? named[0]
}

/** The site's results for a phrase; its front page when there is none. */
export function siteSearchUrl(site: SearchSite, phrase: string): string {
  const q = phrase.trim()
  // A function, so that "$&" in the phrase stays as typed.
  return q ? site.url.replace('{q}', () => encodeURIComponent(q)) : `${new URL(site.url).origin}/`
}

/** Whose login the chosen suggestion for a site has, so picking the work YouTube searches with the work account. */
export function loginOfSuggestion(state: State, site: SearchSite, picked?: Suggestion): string | undefined {
  if (!picked || siteOfSuggestion(picked) !== site) return undefined
  return picked.kind === 'history' ? picked.appId : appIdOfView(state, picked.target)
}

/** The login for a site: the one that was picked, else that of its own app (the one you are in, then this space's, then any). */
export function siteLogin(state: State, site: SearchSite, viewId?: string, picked?: string): string | undefined {
  if (picked && loginApp(state, picked)) return picked
  const own = viewId ? appIdOfView(state, viewId) : undefined
  const isSite = (id: string | undefined): id is string => !!id && siteOfHost(hostOf(state.apps[id]?.url ?? '')) === site
  return [viewId, own, ...viewsInSpace(state, activeSpace(state)), ...Object.keys(state.apps)].find(isSite)
}

/** Where a site's search opens, without asking: with the site's login, else that of the app you are in. With no apps yet, the site becomes the first one. */
export function siteSearchTarget(state: State, site: SearchSite, viewId?: string, picked?: string): OpenTarget {
  const here = [viewId, ...viewsInSpace(state, activeSpace(state)), ...Object.keys(state.apps)]
  const appId = siteLogin(state, site, viewId, picked) ?? here.map((v) => (v ? appIdOfView(state, v) : undefined)).find((id) => !!id && !!loginApp(state, id))
  return appId ? { kind: 'app', appId } : { kind: 'newApp' }
}
