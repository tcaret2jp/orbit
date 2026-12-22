// Arranging a space: Split View panes, moving rows, folders. Pure: each takes a State and returns the next one
// (the same one when there is nothing to do).
import type { AppDef, Item, Pane, Row, Space, SplitGroup, State } from './types'
import { activeSpace, currentView, dropStaleRefs, hostLabel, isWebUrl, loginOf, newId, closeTab } from './model'
import { blankId, foldersOf, groupOf, groupsOf, isBlank, isFolder, isGroup, keyOf, MAX_PANES, MIN_SHARE, neighbour, share, viewsOf, withPane } from './layout'

/** The panes on screen: those of the Split View you are in, or the one view on its own. */
export function currentPanes(state: State): Pane[] {
  const view = currentView(state)
  if (!view) return []
  return groupOf(activeSpace(state), view)?.panes ?? [{ view, w: 1 }]
}

/** The space being worked on: the one with this view or item in it, the current one first. */
function homeOf(state: State, key: string): Space {
  const has = (s: Space) => s.appIds.includes(key) || s.tabIds.includes(key) || !!groupOf(s, key) || !!find(s, key)
  const here = activeSpace(state)
  // A favorite is in every space: here it means the one you are looking at, not one where it is in a Split View.
  return has(here) || state.favoriteIds.includes(key) ? here : (state.spaces.find(has) ?? here)
}

/** Change a copy of a space, then put everything back in step. */
function edit(state: State, spaceId: string, change: (space: Space, state: State) => boolean | void): State {
  const next = structuredClone(state)
  if (change(next.spaces.find((s) => s.id === spaceId)!, next) === false) return state
  return dropStaleRefs(next)
}

function find(space: Space, key: string): { list: Item[]; index: number } | undefined {
  for (const list of [space.layout, space.tabLayout, ...foldersOf(space).map((f) => f.items)] as Item[][]) {
    const index = list.findIndex((x) => keyOf(x) === key)
    if (index >= 0) return { list, index }
  }
  return undefined
}

/** A temp tab can become an app of the space only if it is a web page with a login: not the settings, nor an extension's page. */
export function canPin(state: State, view: string): boolean {
  const tab = state.tabs[view]
  return !!state.apps[view] || (!!tab && !!tab.appId && isWebUrl(tab.url))
}

/** Whether these can be in one Split View: with an app among them, they all have to be apps (or become one). */
export function canMix(state: State, views: string[]): boolean {
  const real = views.filter((v) => !isBlank(v))
  return !real.some((v) => state.apps[v]) || real.every((v) => canPin(state, v))
}

/** A temp tab becomes an app of the space. Its page and its login stay as they are. */
function promote(space: Space, state: State, view: string): void {
  const tab = state.tabs[view]
  if (!tab) return
  const name = (tab.title ?? '').replace(/^\(\d+\+?\)\s*/, '').trim() || hostLabel(tab.url)
  const app: AppDef = { id: view, name, url: tab.url, login: loginOf(state, tab.appId) }
  if (tab.favicon) app.favicon = tab.favicon
  state.apps[view] = app
  delete state.tabs[view]
  space.tabIds = space.tabIds.filter((x) => x !== view)
  space.appIds.push(view)
}

/** Take a view out of wherever it is. `keep`: it stays as a row of its own, right after its Split View.
 *  (A Split View left with one pane becomes a row when everything is put back in step.) */
function pull(space: Space, state: State, view: string, keep = false): void {
  const group = groupOf(space, view)
  if (group) {
    const beside = neighbour(group, view)
    if (state.activeView[space.id] === view) state.activeView[space.id] = beside
    if (group.focus === view && beside) group.focus = beside
    group.panes = share(group.panes.filter((p) => p.view !== view))
    if (keep && !state.favoriteIds.includes(view)) {
      const at = find(space, group.id)!
      at.list.splice(at.index + 1, 0, view)
    }
    return
  }
  const at = !keep && find(space, view)
  if (at) at.list.splice(at.index, 1)
}

/** A Split View with an app in it belongs to the space, and so does everything in it. */
function settle(space: Space, state: State, group: SplitGroup): void {
  if (!group.panes.some((p) => state.apps[p.view])) return
  if (space.tabLayout.includes(group)) {
    space.tabLayout = space.tabLayout.filter((x) => x !== group)
    space.layout.push(group)
  }
  for (const p of group.panes) promote(space, state, p.view)
}

/** The Split View a view is in, or a new one with just that view, in the same place. */
function groupAt(space: Space, view: string): SplitGroup {
  const old = groupOf(space, view)
  if (old) return old
  const group: SplitGroup = { id: newId('group'), panes: [{ view, w: 1 }], focus: view }
  const at = find(space, view)
  // A favorite has no row: its Split View goes on top of the space's apps.
  if (at) at.list[at.index] = group
  else space.layout.unshift(group)
  return group
}

/** Show `view` side by side with `target` (a Split View's id, or a view), as pane `index`. */
export function joinViews(state: State, view: string, target: string, index: number): State {
  const space = homeOf(state, target)
  const known = (v: string) => state.favoriteIds.includes(v) || space.appIds.includes(v) || space.tabIds.includes(v)
  const group = groupsOf(space).find((g) => g.id === target) ?? groupOf(space, target)
  const others = (group?.panes.map((p) => p.view) ?? [target]).filter((v) => v !== view)
  if (!known(view) || !(group || known(target)) || others.length === 0 || others.length >= MAX_PANES || !canMix(state, [view, ...others])) return state
  return edit(state, space.id, (sp, st) => {
    const g = groupsOf(sp).find((x) => x.id === group?.id) ?? groupAt(sp, target)
    const own = g.panes.some((p) => p.view === view)
    if (!own) pull(sp, st, view)
    g.panes = withPane(g.panes, view, index)
    g.focus = view
    st.activeView[sp.id] = view
    settle(sp, st, g)
  })
}

/** Add an empty pane beside `after` (or the pane you are in). `id` is undefined when there is no room, or one is open already. */
export function addPane(state: State, after?: string): { state: State; id?: string } {
  const space = activeSpace(state)
  const current = currentView(state)
  if (!current) return { state }
  const panes = currentPanes(state)
  if (panes.length >= MAX_PANES || panes.some((p) => isBlank(p.view))) return { state }
  const id = blankId(newId('pane'))
  const next = edit(state, space.id, (sp, st) => {
    const g = groupAt(sp, current)
    const at = g.panes.findIndex((p) => p.view === (after ?? current))
    g.panes = withPane(g.panes, id, (at < 0 ? g.panes.length - 1 : at) + 1)
    st.activeView[sp.id] = id
  })
  return { state: next, id }
}

/** Whether a view can go in an empty pane. */
export function canFill(state: State, blank: string, view: string): boolean {
  const group = groupOf(homeOf(state, blank), blank)
  return !!group && canMix(state, [view, ...group.panes.map((p) => p.view)])
}

/** Put a view in an empty pane. */
export function fillPane(state: State, blank: string, view: string): State {
  const space = homeOf(state, blank)
  if (!canFill(state, blank, view) || groupOf(space, blank)!.panes.some((p) => p.view === view)) return state
  return edit(state, space.id, (sp, st) => {
    pull(sp, st, view)
    const g = groupOf(sp, blank)!
    g.panes.find((p) => p.view === blank)!.view = view
    g.focus = view
    st.activeView[sp.id] = view
    settle(sp, st, g)
  })
}

/** Close a pane. A temp tab closes for good; an app stays in the space, as a row right after the Split View. */
export function closePane(state: State, view: string): State {
  if (state.tabs[view]) return closeTab(state, view)
  const space = homeOf(state, view)
  if (!groupOf(space, view)) return state
  return edit(state, space.id, (sp, st) => pull(sp, st, view, !isBlank(view)))
}

/** The panes' shares of the width, left to right. */
export function resizePanes(state: State, groupId: string, widths: number[]): State {
  const space = homeOf(state, groupId)
  const group = groupsOf(space).find((g) => g.id === groupId)
  if (!group || !Array.isArray(widths) || widths.length !== group.panes.length || !widths.every((w) => Number.isFinite(w) && w > 0)) return state
  const total = widths.reduce((a, w) => a + w, 0)
  return edit(state, space.id, (sp) => {
    const g = groupsOf(sp).find((x) => x.id === groupId)!
    g.panes = share(g.panes.map((p, i) => ({ view: p.view, w: Math.round((widths[i] / total) * 10000) / 10000 })))
  })
}

/** The two panes beside a divider after it moves by `delta` (a share of the width); the others keep theirs. */
export function dragDivider(widths: number[], at: number, delta: number): number[] {
  const sum = widths[at] + widths[at + 1]
  const min = Math.min(MIN_SHARE, sum / 2)
  let w = Math.max(min, Math.min(sum - min, widths[at] + delta))
  // It catches in the middle.
  if (Math.abs(w - sum / 2) < 0.012) w = sum / 2
  return widths.map((x, i) => (i === at ? w : i === at + 1 ? sum - w : x))
}

/**
 * Move a row, a Split View or a folder: before `before`, or to the end of `list` ('apps', 'tabs' or a folder's id).
 * A temp tab put among the apps becomes one; an app never goes down among the temp tabs (it stays last of the apps).
 * `unpin`: a favorite dragged off its tile becomes an app of this space.
 */
export function place(state: State, key: string, to: { list: string; before?: string; unpin?: boolean }): State {
  const space = activeSpace(state)
  const at = find(space, key)
  const item: Item | undefined = at ? at.list[at.index] : key
  const views = viewsOf([item])
  const favorite = typeof item === 'string' && state.favoriteIds.includes(item)
  if (!at && !favorite && !groupOf(space, key)) return state
  if (favorite && !to.unpin) return groupOf(space, key) ? edit(state, space.id, (sp, st) => pull(sp, st, key)) : state
  const isApps = isFolder(item) || views.some((v) => state.apps[v])
  const list = isApps && to.list === 'tabs' ? 'apps' : to.list
  const before = list === to.list ? to.before : undefined
  if (before === key || (isFolder(item) && list !== 'apps')) return state
  if (list !== 'tabs' && !views.every((v) => canPin(state, v) || isBlank(v))) return state
  if (list !== 'tabs' && list !== 'apps' && !foldersOf(space).some((f) => f.id === list)) return state
  return edit(state, space.id, (sp, st) => {
    const own = find(sp, key)
    const moving: Item = own ? own.list[own.index] : key
    if (favorite) {
      st.favoriteIds = st.favoriteIds.filter((x) => x !== key)
      sp.appIds.push(key)
    }
    if (typeof moving === 'string') pull(sp, st, moving)
    else own!.list.splice(own!.index, 1)
    const folder = foldersOf(sp).find((f) => f.id === list)
    if (folder) folder.open = true
    const target: Item[] = folder ? folder.items : list === 'tabs' ? sp.tabLayout : sp.layout
    const i = before === undefined ? -1 : target.findIndex((x) => keyOf(x) === before)
    target.splice(i < 0 ? target.length : i, 0, moving)
    if (list !== 'tabs') for (const v of views) promote(sp, st, v)
  })
}

export function addFolder(state: State, name = '新しいフォルダ'): { state: State; id: string } {
  const id = newId('folder')
  return { id, state: edit(state, state.activeSpaceId, (sp) => void sp.layout.push({ id, name, open: true, items: [] })) }
}

export function updateFolder(state: State, id: string, patch: { name?: string; open?: boolean }): State {
  const space = state.spaces.find((s) => foldersOf(s).some((f) => f.id === id))
  if (!space) return state
  return edit(state, space.id, (sp) => {
    const f = foldersOf(sp).find((x) => x.id === id)!
    if (typeof patch.name === 'string') f.name = patch.name.trim() || f.name
    if (typeof patch.open === 'boolean') f.open = patch.open
  })
}

/** Take a folder away; what was in it stays, in its place. */
export function dissolveFolder(state: State, id: string): State {
  const space = state.spaces.find((s) => foldersOf(s).some((f) => f.id === id))
  if (!space) return state
  return edit(state, space.id, (sp) => {
    sp.layout = sp.layout.flatMap((x): Item[] => (isFolder(x) && x.id === id ? (x.items as Row[]) : [x]))
  })
}

/** What a closed folder still shows: the row you are in. */
export function shownIn(items: Row[], open: boolean, active: string | undefined): Row[] {
  return open ? items : items.filter((x) => (isGroup(x) ? x.panes.some((p) => p.view === active) : x === active))
}
