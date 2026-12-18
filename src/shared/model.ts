// Pure functions that change State. The main process owns State and calls these.
import type { AppDef, Settings, Space, State, TempTab } from './types'

const SPACE_COLORS = ['#B8CCD0', '#C9C3EE', '#F3C9B6', '#BFE0C8', '#F2DFA7', '#E9C1D3']

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

export function defaultState(): State {
  const space: Space = { id: 'space-work', name: 'Work', icon: '✱', color: SPACE_COLORS[0], appIds: [], tabIds: [] }
  return {
    version: 1,
    apps: {},
    tabs: {},
    spaces: [space],
    favoriteIds: [],
    activeSpaceId: space.id,
    activeView: {},
    splitView: {},
    settings: { badgeStyle: 'dot', muteAll: false, sidebarWidth: 240, sidebarHidden: false, topBar: true, theme: 'cosmos' },
  }
}

/** Fill in anything missing from a state file written by an older or broken version. */
/** The same apps and spaces with every temp tab (and Split View) gone: what a new window starts with. */
export function withoutTabs(state: State): State {
  const gone = (id: string | undefined) => !!id && !!state.tabs[id]
  const activeView = Object.fromEntries(Object.entries(state.activeView).filter(([, id]) => !gone(id)))
  // Split View is part of how the last window was arranged, so it does not come back either.
  return { ...state, tabs: {}, spaces: state.spaces.map((s) => ({ ...s, tabIds: [] })), activeView, splitView: {} }
}

/** Deep space behind the cosmos theme; also the window colour before the page draws. */
export const COSMOS_BG = '#070816'

/** The colour behind everything, for the window itself (shown while it loads or resizes). */
export function windowColor(state: State): string {
  return state.settings.theme === 'cosmos' ? COSMOS_BG : activeSpace(state).color
}

export const SIDEBAR_MIN = 180
export const SIDEBAR_MAX = 440

/** Apply a settings change from the UI, keeping only known keys with values of the right kind. */
export function patchSettings(current: Settings, patch: Partial<Settings>): Settings {
  const next = { ...current }
  if (patch.badgeStyle === 'dot' || patch.badgeStyle === 'number') next.badgeStyle = patch.badgeStyle
  if (typeof patch.muteAll === 'boolean') next.muteAll = patch.muteAll
  if (typeof patch.sidebarHidden === 'boolean') next.sidebarHidden = patch.sidebarHidden
  if (typeof patch.topBar === 'boolean') next.topBar = patch.topBar
  if (patch.theme === 'cosmos' || patch.theme === 'arc') next.theme = patch.theme
  if (typeof patch.sidebarWidth === 'number' && Number.isFinite(patch.sidebarWidth)) {
    next.sidebarWidth = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(patch.sidebarWidth)))
  }
  return next
}

export function normalize(raw: unknown): State {
  const base = defaultState()
  if (!raw || typeof raw !== 'object') return base
  const s = raw as Partial<State>
  const apps = s.apps && typeof s.apps === 'object' ? s.apps : {}
  const tabs: Record<string, TempTab> = {}
  for (const [id, t] of Object.entries(s.tabs ?? {})) if (t && apps[t.appId]) tabs[id] = t
  const spaces = Array.isArray(s.spaces) && s.spaces.length > 0 ? s.spaces : base.spaces
  const fixed = spaces.map((sp) => ({
    ...sp,
    appIds: (sp.appIds ?? []).filter((id) => apps[id]),
    tabIds: (sp.tabIds ?? []).filter((id) => tabs[id]),
  }))
  const activeSpaceId = fixed.some((sp) => sp.id === s.activeSpaceId) ? s.activeSpaceId! : fixed[0].id
  return dropStaleRefs({
    version: 1,
    apps,
    tabs,
    spaces: fixed,
    favoriteIds: (s.favoriteIds ?? []).filter((id) => apps[id]),
    activeSpaceId,
    activeView: s.activeView ?? {},
    splitView: s.splitView ?? {},
    // Saved settings go through the same checks as changes from the UI.
    settings: patchSettings(base.settings, s.settings ?? {}),
  })
}

export function activeSpace(state: State): Space {
  return state.spaces.find((s) => s.id === state.activeSpaceId) ?? state.spaces[0]
}

/** The app whose login a view uses: the app itself, or the app a temp tab came from. */
export function appIdOfView(state: State, viewId: string): string | undefined {
  if (state.apps[viewId]) return viewId
  return state.tabs[viewId]?.appId
}

export function partitionOf(appId: string): string {
  return `persist:app-${appId}`
}

/** Views that can be shown in a space: favorites, pinned apps and its temp tabs. */
export function viewsInSpace(state: State, space: Space): string[] {
  return [...state.favoriteIds, ...space.appIds.filter((id) => !state.favoriteIds.includes(id)), ...space.tabIds]
}

/** The view to show for a space; falls back to the first view if the saved one is gone. */
export function currentView(state: State, spaceId = state.activeSpaceId): string | undefined {
  const space = state.spaces.find((s) => s.id === spaceId)
  if (!space) return undefined
  const views = viewsInSpace(state, space)
  const saved = state.activeView[spaceId]
  return saved && views.includes(saved) ? saved : views[0]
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
  return { state: next, id }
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
  const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([, t]) => t.appId !== id))
  return dropStaleRefs({
    ...state,
    apps,
    tabs,
    favoriteIds: state.favoriteIds.filter((x) => x !== id),
    spaces: state.spaces.map((s) => ({ ...s, appIds: s.appIds.filter((x) => x !== id), tabIds: s.tabIds.filter((t) => tabs[t]) })),
  })
}

/** Forget selections that point at deleted spaces, apps or tabs. */
export function dropStaleRefs(state: State): State {
  const ok = (spaceId: string, viewId: string | undefined) => {
    const space = state.spaces.find((s) => s.id === spaceId)
    return !!space && !!viewId && viewsInSpace(state, space).includes(viewId)
  }
  const clean = (m: Record<string, string | undefined>) => Object.fromEntries(Object.entries(m).filter(([k, v]) => ok(k, v)))
  return { ...state, activeView: clean(state.activeView), splitView: clean(state.splitView) }
}

/** The space a view belongs to: where the app is pinned or the tab lives. Favorites belong to every space. */
export function spaceOfView(state: State, viewId: string): string | undefined {
  return state.spaces.find((s) => s.appIds.includes(viewId) || s.tabIds.includes(viewId))?.id
}

export function setFavorite(state: State, id: string, favorite: boolean, spaceId = state.activeSpaceId): State {
  if (!state.apps[id]) return state
  if (favorite) {
    return {
      ...state,
      favoriteIds: state.favoriteIds.includes(id) ? state.favoriteIds : [...state.favoriteIds, id],
      spaces: state.spaces.map((s) => ({ ...s, appIds: s.appIds.filter((x) => x !== id) })),
    }
  }
  return {
    ...state,
    favoriteIds: state.favoriteIds.filter((x) => x !== id),
    spaces: state.spaces.map((s) => (s.id === spaceId && !s.appIds.includes(id) ? { ...s, appIds: [...s.appIds, id] } : s)),
  }
}

/** Move an item inside a list (favorites, pinned apps or tabs). */
export function moveInList(list: string[], id: string, toIndex: number): string[] {
  const from = list.indexOf(id)
  if (from < 0) return list
  const next = list.filter((x) => x !== id)
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, id)
  return next
}

/** Add a temp tab at the top of the space where it was opened. */
export function addTab(state: State, opts: { appId: string; url: string; spaceId?: string; select?: boolean }): { state: State; id: string } {
  const id = newId('tab')
  const spaceId = opts.spaceId ?? state.activeSpaceId
  const tab: TempTab = { id, appId: opts.appId, url: opts.url }
  return {
    id,
    state: {
      ...state,
      tabs: { ...state.tabs, [id]: tab },
      spaces: state.spaces.map((s) => (s.id === spaceId ? { ...s, tabIds: [id, ...s.tabIds] } : s)),
      activeView: opts.select === false ? state.activeView : { ...state.activeView, [spaceId]: id },
    },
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
  const splitView = { ...state.splitView }
  const spaces = state.spaces.map((s) => {
    const i = s.tabIds.indexOf(id)
    if (i < 0) return s
    const tabIds = s.tabIds.filter((x) => x !== id)
    if (activeView[s.id] === id) {
      // Like Arc: the tab below, else the one above, else the app the tab came from.
      const opener = state.tabs[id].appId
      const openerHere = state.favoriteIds.includes(opener) || s.appIds.includes(opener)
      activeView[s.id] = tabIds[i] ?? tabIds[i - 1] ?? (openerHere ? opener : undefined)
    }
    if (splitView[s.id] === id) delete splitView[s.id]
    return { ...s, tabIds }
  })
  return { ...state, tabs, spaces, activeView, splitView }
}

export function addSpace(state: State, opts: { name: string; icon?: string; color?: string }): { state: State; id: string } {
  const id = newId('space')
  const color = opts.color ?? SPACE_COLORS[state.spaces.length % SPACE_COLORS.length]
  const space: Space = { id, name: opts.name.trim() || 'Space', icon: opts.icon?.trim() || '●', color, appIds: [], tabIds: [] }
  return { id, state: { ...state, spaces: [...state.spaces, space], activeSpaceId: id } }
}

export function updateSpace(state: State, id: string, patch: Partial<Pick<Space, 'name' | 'icon' | 'color'>>): State {
  return { ...state, spaces: state.spaces.map((s) => (s.id === id ? { ...s, ...patch } : s)) }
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

export function selectView(state: State, viewId: string): State {
  const space = activeSpace(state)
  if (!viewsInSpace(state, space).includes(viewId)) return state
  const split = state.splitView[space.id]
  // Picking the view that is in the other pane swaps the panes instead of showing it twice.
  if (split === viewId) {
    const current = currentView(state)
    return {
      ...state,
      activeView: { ...state.activeView, [space.id]: viewId },
      splitView: { ...state.splitView, [space.id]: current },
    }
  }
  return { ...state, activeView: { ...state.activeView, [space.id]: viewId } }
}

/**
 * Turn Split View on or off for the current space.
 * The second pane shows `preferred` (the view you were on before) or the next view in the sidebar.
 */
export function toggleSplit(state: State, preferred?: string): State {
  const space = activeSpace(state)
  const splitView = { ...state.splitView }
  if (splitView[space.id]) {
    delete splitView[space.id]
    return { ...state, splitView }
  }
  const current = currentView(state)
  const views = viewsInSpace(state, space).filter((v) => v !== current)
  const other = preferred && views.includes(preferred) ? preferred : views[0]
  if (!other) return state
  return { ...state, splitView: { ...splitView, [space.id]: other } }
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
