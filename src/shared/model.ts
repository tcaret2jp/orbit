// Pure functions that change State. The main process owns State and calls these.
import type { AppDef, Row, Settings, Space, State, TempTab } from './types'
import { groupOf, isBlank, neighbour, readItems, tidy, withoutBlanks } from './layout'

/** Pastel space colours, offered first in the space dialog and used in turn for new spaces. Any #rrggbb is allowed. */
export const SPACE_COLORS = ['#FBD3E0', '#FDE2C8', '#FBF0C4', '#D8F0CF', '#CDEFE9', '#CFE3F8', '#DCD6F7', '#EBD5F2', '#F6D6CF', '#E4EBD0', '#D7E6EA', '#E8E1D6']

/** A colour the UI may use: #rgb or #rrggbb. */
export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)
}

/** Whether dark text reads well on this colour (false for dark colours, which get light text). */
export function isLightColor(color: string): boolean {
  if (!isColor(color)) return true
  let hex = color.slice(1)
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.28
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function defaultState(): State {
  const space: Space = { id: 'space-default', name: 'Default', icon: '👋', color: SPACE_COLORS[0], appIds: [], tabIds: [], layout: [], tabLayout: [] }
  return {
    version: 1,
    apps: {},
    tabs: {},
    spaces: [space],
    favoriteIds: [],
    activeSpaceId: space.id,
    activeView: {},
    settings: { badgeStyle: 'dot', muteAll: false, sidebarWidth: 240, sidebarHidden: false, autoUpdate: true, pinnedExtensions: [], autoPip: true },
  }
}

/** The same apps and spaces with every temp tab gone: what a new window starts with. Each space's Split Views and
 *  folders come back as they were, open view included; the ones made of temp tabs go with their tabs. */
export function withoutTabs(state: State): State {
  const full = withoutBlanks(state)
  const activeView = Object.fromEntries(Object.entries(full.activeView).filter(([, id]) => !!id && !state.tabs[id]))
  return tidy({ ...full, tabs: {}, spaces: full.spaces.map((s) => ({ ...s, tabIds: [], tabLayout: [] })), activeView })
}

/** The night sky of the Orbit screen: also the window's colour until you leave it, so nothing pastel flashes first. */
export const STAGE_BG = '#05050f'

/** The colour behind everything, for the window itself (shown while it loads or resizes). */
export function windowColor(state: State, home = false): string {
  return home ? STAGE_BG : activeSpace(state).color
}

/** Narrow enough for a small window, wide enough that the top row keeps all its buttons at full size on a Mac:
 *  72px of window buttons + four 30px buttons 4px apart, inside 10px padding. */
export const SIDEBAR_MIN = 230
export const SIDEBAR_MAX = 440
/** The page area never gets narrower than this: a narrow window shrinks the sidebar first. */
export const PAGE_MIN = 320

/** The sidebar width actually drawn in a window this wide (the saved width is kept for when the window grows again). */
export function sidebarWidthFor(saved: number, windowWidth: number): number {
  return Math.max(SIDEBAR_MIN, Math.min(saved, windowWidth - PAGE_MIN))
}

/** Apply a settings change from the UI, keeping only known keys with values of the right kind. */
export function patchSettings(current: Settings, patch: Partial<Settings>): Settings {
  const next = { ...current }
  if (patch.badgeStyle === 'dot' || patch.badgeStyle === 'number') next.badgeStyle = patch.badgeStyle
  if (typeof patch.muteAll === 'boolean') next.muteAll = patch.muteAll
  if (typeof patch.sidebarHidden === 'boolean') next.sidebarHidden = patch.sidebarHidden
  if (typeof patch.autoUpdate === 'boolean') next.autoUpdate = patch.autoUpdate
  if (typeof patch.autoPip === 'boolean') next.autoPip = patch.autoPip
  if (Array.isArray(patch.pinnedExtensions)) {
    next.pinnedExtensions = [...new Set(patch.pinnedExtensions.filter((id): id is string => typeof id === 'string' && /^[a-p]{32}$/.test(id)))]
  }
  if (typeof patch.sidebarWidth === 'number' && Number.isFinite(patch.sidebarWidth)) {
    next.sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(patch.sidebarWidth)))
  }
  return next
}

/** Fill in anything missing from a state file written by an older or broken version. */
export function normalize(raw: unknown): State {
  const base = defaultState()
  if (!raw || typeof raw !== 'object') return base
  const s = raw as Partial<State>
  // A file that is valid JSON but the wrong shape (by hand, or a broken write) must not stop Orbit from starting.
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const apps: State['apps'] = {}
  const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '')
  if (isObject(s.apps)) {
    for (const [id, a] of Object.entries(s.apps)) {
      // The fields the UI reads as text are text (an app named 123 would break its letter icon).
      if (isObject(a)) apps[id] = { ...(a as unknown as State['apps'][string]), id: typeof a.id === 'string' ? a.id : id, name: text(a.name), url: text(a.url) }
    }
  }
  const tabs: Record<string, TempTab> = {}
  if (isObject(s.tabs)) {
    for (const [id, t] of Object.entries(s.tabs)) {
      if (isObject(t) && ((typeof t.appId === 'string' && loginIn(apps, t.appId)) || (typeof t.url === 'string' && internalPage(t.url)))) {
        tabs[id] = t as unknown as TempTab
      }
    }
  }
  const saved = Array.isArray(s.spaces) ? (s.spaces as unknown[]).filter((sp): sp is Space => isObject(sp) && typeof sp.id === 'string') : []
  const spaces = saved.length > 0 ? saved : base.spaces
  const fixed = spaces.map((sp, i) => ({
    ...sp,
    color: isColor(sp.color) ? sp.color : SPACE_COLORS[i % SPACE_COLORS.length],
    appIds: ids(sp.appIds).filter((id) => apps[id]),
    tabIds: ids(sp.tabIds).filter((id) => tabs[id]),
    layout: readItems(sp.layout),
    tabLayout: readItems(sp.tabLayout, false) as Row[],
  }))
  const activeSpaceId = fixed.some((sp) => sp.id === s.activeSpaceId) ? s.activeSpaceId! : fixed[0].id
  return dropStaleRefs({
    version: 1,
    apps,
    tabs,
    spaces: fixed,
    favoriteIds: ids(s.favoriteIds).filter((id) => apps[id]),
    activeSpaceId,
    activeView: isObject(s.activeView) ? (s.activeView as State['activeView']) : {},
    // Saved settings go through the same checks as changes from the UI.
    settings: patchSettings(base.settings, isObject(s.settings) ? s.settings : {}),
  })
}

export function activeSpace(state: State): Space {
  return state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0]
}

/** Whose login a view uses: the app itself, or the app a temp tab came from (also once that tab has become an app).
 *  That app may be gone while an app that shares its login is still here: see loginApp. */
export function appIdOfView(state: State, viewId: string): string | undefined {
  if (state.apps[viewId]) return loginOf(state, viewId)
  return state.tabs[viewId]?.appId || undefined
}

/** The login an app uses: its own, unless it began as a tab of another app. */
export function loginOf(state: State, appId: string): string {
  return state.apps[appId]?.login ?? appId
}

function loginIn(apps: State['apps'], login: string): AppDef | undefined {
  return apps[login] ?? Object.values(apps).find((a) => a.login === login)
}

/** The app a login goes by: its own app, or once that is deleted, one that still uses it. */
export function loginApp(state: State, login: string): AppDef | undefined {
  return loginIn(state.apps, login)
}

/** Orbit's own pages. chrome://settings and chrome://extensions lead here too, as Electron has no such pages. */
export type InternalPage = 'settings' | 'extensions'

export function internalPage(url: string | undefined): InternalPage | undefined {
  const m = url?.trim().toLowerCase().match(/^(orbit|chrome):\/\/([a-z-]+)[^#]*(#.*)?$/)
  if (!m) return undefined
  if (m[2] === 'settings' || m[2] === 'preferences') return m[3] === '#extensions' ? 'extensions' : 'settings'
  if (m[2] === 'extensions') return 'extensions'
  return undefined
}

/** The URL of the settings tab, scrolled to a section. */
export function internalUrl(page: InternalPage): string {
  return page === 'extensions' ? 'orbit://settings#extensions' : 'orbit://settings'
}

/** The open settings tab, if any. */
export function settingsTab(state: State): string | undefined {
  return Object.values(state.tabs).find((t) => internalPage(t.url))?.id
}

/**
 * Open Orbit's settings as a tab in the current space, or go to the one already open (there is only one).
 * Returns the tab id and whether it was just made.
 */
export function openSettingsTab(state: State, page: InternalPage): { state: State; id: string; created: boolean } {
  const url = internalUrl(page)
  const open = settingsTab(state)
  if (open) {
    const home = state.spaces.find((s) => s.tabIds.includes(open))
    let next = updateTab(state, open, { url })
    if (home) next = selectView(selectSpace(next, home.id), open)
    return { state: next, id: open, created: false }
  }
  const { state: next, id } = addTab(state, { appId: '', url })
  return { state: updateTab(next, id, { title: '設定' }), id, created: true }
}

/** chrome:// pages Electron has itself (chrome://gpu and the like). They open as tabs only when typed in the command bar. */
export function isChromeUrl(url: string): boolean {
  return /^chrome:\/\/[a-z-]+/i.test(url.trim()) && !internalPage(url)
}

export function partitionOf(appId: string): string {
  return `persist:app-${appId}`
}

/** Views that can be shown in a space: favorites, pinned apps and its temp tabs. */
export function viewsInSpace(state: State, space: Space): string[] {
  return [...state.favoriteIds, ...space.appIds.filter((id) => !state.favoriteIds.includes(id)), ...space.tabIds]
}

/** Whether a space can show a view: one of its own, or an empty pane in one of its Split Views. */
function canShow(state: State, space: Space, viewId: string): boolean {
  return isBlank(viewId) ? !!groupOf(space, viewId) : viewsInSpace(state, space).includes(viewId)
}

/** The view to show for a space; falls back to the first view if the saved one is gone. */
export function currentView(state: State, spaceId = state.activeSpaceId): string | undefined {
  const space = state.spaces.find((s) => s.id === spaceId)
  if (!space) return undefined
  const saved = state.activeView[spaceId]
  return saved && canShow(state, space, saved) ? saved : viewsInSpace(state, space)[0]
}

export function normalizeUrl(input: string): string {
  const text = input.trim()
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:/]+:\d/.test(text)) return text
  return `https://${text}`
}

/** Only web pages may be opened in an app: no file:, javascript: or other schemes. */
export function isWebUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

export function addApp(state: State, opts: { name: string; url: string; spaceId?: string; favorite?: boolean }): { state: State; id: string } {
  const id = newId('app')
  const url = normalizeUrl(opts.url)
  const name = opts.name.trim() || hostLabel(url)
  const app: AppDef = { id, name, url }
  const spaceId = opts.spaceId ?? state.activeSpaceId
  const next: State = {
    ...state,
    apps: { ...state.apps, [id]: app },
    favoriteIds: opts.favorite ? [...state.favoriteIds, id] : state.favoriteIds,
    spaces: opts.favorite ? state.spaces : state.spaces.map((s) => (s.id === spaceId ? { ...s, appIds: [...s.appIds, id] } : s)),
    activeView: { ...state.activeView, [spaceId]: id },
  }
  return { state: tidy(next), id }
}

export function updateApp(state: State, id: string, patch: Partial<Omit<AppDef, 'id'>>): State {
  const app = state.apps[id]
  if (!app) return state
  const fixed = patch.url !== undefined ? { ...patch, url: normalizeUrl(patch.url) } : patch
  return { ...state, apps: { ...state.apps, [id]: { ...app, ...fixed } } }
}

export function removeApp(state: State, id: string): State {
  if (!state.apps[id]) return state
  const apps = { ...state.apps }
  delete apps[id]
  // Its tabs close with it, unless another app still uses the same login.
  const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([, t]) => !t.appId || loginIn(apps, t.appId)))
  return dropStaleRefs({
    ...state,
    apps,
    tabs,
    favoriteIds: state.favoriteIds.filter((x) => x !== id),
    spaces: state.spaces.map((s) => ({ ...s, appIds: s.appIds.filter((x) => x !== id), tabIds: s.tabIds.filter((t) => tabs[t]) })),
  })
}

/** Forget selections that point at deleted spaces, apps or tabs. */
export function dropStaleRefs(raw: State): State {
  // A pane that is gone hands over to the one beside it, so the rest of its Split View stays on screen.
  const activeView = { ...raw.activeView }
  const state = tidy(raw)
  for (const [spaceId, viewId] of Object.entries(activeView)) {
    const space = state.spaces.find((s) => s.id === spaceId)
    if (space && viewId && canShow(state, space, viewId)) continue
    const before = raw.spaces.find((s) => s.id === spaceId)
    const next = before && viewId ? groupOf(before, viewId)?.panes.find((p) => space && canShow(state, space, p.view))?.view : undefined
    if (next) activeView[spaceId] = next
    else delete activeView[spaceId]
  }
  return tidy({ ...state, activeView })
}

/** The space a view belongs to: where the app is pinned or the tab lives. Favorites belong to every space. */
export function spaceOfView(state: State, viewId: string): string | undefined {
  return state.spaces.find((s) => s.appIds.includes(viewId) || s.tabIds.includes(viewId))?.id
}

export function setFavorite(state: State, id: string, favorite: boolean, spaceId = state.activeSpaceId): State {
  if (!state.apps[id]) return state
  if (favorite) {
    return tidy({
      ...state,
      favoriteIds: state.favoriteIds.includes(id) ? state.favoriteIds : [...state.favoriteIds, id],
      spaces: state.spaces.map((s) => ({ ...s, appIds: s.appIds.filter((x) => x !== id) })),
    })
  }
  return dropStaleRefs({
    ...state,
    favoriteIds: state.favoriteIds.filter((x) => x !== id),
    spaces: state.spaces.map((s) => (s.id === spaceId && !s.appIds.includes(id) ? { ...s, appIds: [...s.appIds, id] } : s)),
  })
}

/** Move an item inside a list (the favorites). */
export function moveInList(list: string[], id: string, toIndex: number): string[] {
  const from = list.indexOf(id)
  if (from < 0) return list
  const next = list.filter((x) => x !== id)
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, id)
  return next
}

/** Add a temp tab at the top of the space where it was opened. */
export function addTab(state: State, opts: { appId: string; opener?: string; url: string; spaceId?: string; select?: boolean }): { state: State; id: string } {
  const id = newId('tab')
  const spaceId = opts.spaceId ?? state.activeSpaceId
  const tab: TempTab = { id, appId: loginOf(state, opts.appId), url: opts.url }
  const opener = opts.opener && state.apps[opts.opener] ? opts.opener : opts.appId
  if (opener !== tab.appId) tab.opener = opener
  return {
    id,
    state: tidy({
      ...state,
      tabs: { ...state.tabs, [id]: tab },
      spaces: state.spaces.map((s) => (s.id === spaceId ? { ...s, tabIds: [id, ...s.tabIds] } : s)),
      activeView: opts.select === false ? state.activeView : { ...state.activeView, [spaceId]: id },
    }),
  }
}

export function updateTab(state: State, id: string, patch: Partial<Omit<TempTab, 'id' | 'appId'>>): State {
  const tab = state.tabs[id]
  if (!tab) return state
  return { ...state, tabs: { ...state.tabs, [id]: { ...tab, ...patch } } }
}

/** Close a temp tab. The tab below it (or above, if it was last) becomes active, like Arc. */
export function closeTab(state: State, id: string): State {
  if (!state.tabs[id]) return state
  const tabs = { ...state.tabs }
  delete tabs[id]
  const activeView = { ...state.activeView }
  const spaces = state.spaces.map((s) => {
    const i = s.tabIds.indexOf(id)
    if (i < 0) return s
    const tabIds = s.tabIds.filter((x) => x !== id)
    const group = groupOf(s, id)
    if (activeView[s.id] === id && group) {
      // In a Split View the pane beside it takes over.
      activeView[s.id] = neighbour(group, id)
    } else if (activeView[s.id] === id) {
      // Like Arc: the tab below, else the one above, else the app the tab came from.
      const opener = state.tabs[id].opener ?? state.tabs[id].appId
      const openerHere = state.favoriteIds.includes(opener) || s.appIds.includes(opener)
      activeView[s.id] = tabIds[i] ?? tabIds[i - 1] ?? (openerHere ? opener : undefined)
    }
    return { ...s, tabIds }
  })
  return tidy({ ...state, tabs, spaces, activeView })
}

export function addSpace(state: State, opts: { name: string; icon?: string; color?: string }): { state: State; id: string } {
  const id = newId('space')
  const color = isColor(opts.color) ? opts.color : SPACE_COLORS[state.spaces.length % SPACE_COLORS.length]
  const space: Space = { id, name: opts.name.trim() || 'Space', icon: opts.icon?.trim() || '●', color, appIds: [], tabIds: [], layout: [], tabLayout: [] }
  return { id, state: { ...state, spaces: [...state.spaces, space], activeSpaceId: id } }
}

export function updateSpace(state: State, id: string, patch: Partial<Pick<Space, 'name' | 'icon' | 'color'>>): State {
  const fixed = { ...patch }
  if (fixed.color !== undefined && !isColor(fixed.color)) delete fixed.color
  return { ...state, spaces: state.spaces.map((s) => (s.id === id ? { ...s, ...fixed } : s)) }
}

/** Delete a space and its temp tabs. Its pinned apps stay if another space or the favorites use them. */
export function removeSpace(state: State, id: string): State {
  if (state.spaces.length <= 1) return state
  const space = state.spaces.find((s) => s.id === id)
  if (!space) return state
  let next: State = state
  for (const tabId of space.tabIds) next = closeTab(next, tabId)
  next = { ...next, spaces: next.spaces.filter((s) => s.id !== id) }
  for (const appId of space.appIds) {
    const usedElsewhere = next.favoriteIds.includes(appId) || next.spaces.some((s) => s.appIds.includes(appId))
    if (!usedElsewhere) next = removeApp(next, appId)
  }
  if (next.activeSpaceId === id) next = { ...next, activeSpaceId: next.spaces[0].id }
  return dropStaleRefs(next)
}

/** Show a view. One that is in a Split View brings all its panes, and is the one you are in. */
export function selectView(state: State, viewId: string): State {
  const space = activeSpace(state)
  if (!canShow(state, space, viewId)) return state
  return tidy({ ...state, activeView: { ...state.activeView, [space.id]: viewId } })
}

export function selectSpace(state: State, spaceId: string): State {
  if (!state.spaces.some((s) => s.id === spaceId)) return state
  return { ...state, activeSpaceId: spaceId }
}

/** Space n (1-based), for ⌘1–9. */
export function spaceAt(state: State, n: number): string | undefined {
  return state.spaces[n - 1]?.id
}

export function hostLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '')
    const name = host.split('.')[0] ?? host
    return name.charAt(0).toUpperCase() + name.slice(1)
  } catch {
    return url
  }
}

const HALF_LIFE_DAYS = 30
const DAY = 86_400_000

/** How much an app's openings weigh at `now`: each opening counts 1 and halves every 30 days. */
function useScore(app: AppDef | undefined, now: number): number {
  if (!app?.score || !app.lastOpened) return 0
  return app.score * Math.pow(0.5, Math.max(0, now - app.lastOpened) / DAY / HALF_LIFE_DAYS)
}

/** Count one opening of an app. */
export function noteOpen(state: State, id: string, now: number): State {
  const app = state.apps[id]
  if (!app) return state
  const score = useScore(app, now) + 1
  return { ...state, apps: { ...state.apps, [id]: { ...app, opens: (app.opens ?? 0) + 1, score, lastOpened: now } } }
}

/**
 * Apps in the order you are likely to want them: the ones you open most first, the more recent breaking ties,
 * otherwise the order you put them in. Each opening fades over about a month, so old habits give way to new ones.
 */
export function byUse(state: State, ids: string[], now: number): string[] {
  return ids
    .map((id, i) => ({ id, i, s: useScore(state.apps[id], now), t: state.apps[id]?.lastOpened ?? 0 }))
    .sort((a, b) => b.s - a.s || b.t - a.t || a.i - b.i)
    .map((x) => x.id)
}
