// How a space's sidebar is arranged: rows, Split View groups and folders. `Space.appIds` and `Space.tabIds` say what is
// in the space; `Space.layout` and `Space.tabLayout` say how it is arranged. `tidy` keeps the two in step.
import type { Folder, Item, Pane, Row, Space, SplitGroup, State } from './types'

export const MAX_PANES = 4
/** No pane gets narrower than this share of the page area by dragging a divider. */
export const MIN_SHARE = 0.15
/** Between two panes, and the height of the bar on top of each (only while there are several). */
export const PANE_GAP = 10
export const PANE_BAR = 36

const BLANK = 'blank-'
/** An empty pane, waiting for you to choose what goes in it. */
export const isBlank = (id: unknown): boolean => typeof id === 'string' && id.startsWith(BLANK)
export const blankId = (n: number | string): string => `${BLANK}${n}`

export const isGroup = (x: Item | undefined): x is SplitGroup => typeof x === 'object' && 'panes' in x
export const isFolder = (x: Item | undefined): x is Folder => typeof x === 'object' && 'items' in x
export const keyOf = (x: Item): string => (typeof x === 'string' ? x : x.id)

export const foldersOf = (space: Space): Folder[] => space.layout.filter(isFolder)
/** Rows and groups with the folders opened up, in order. */
export const rowsOf = (items: Item[]): Row[] => items.flatMap((x) => (isFolder(x) ? x.items : [x]))
export const viewsOf = (items: Item[]): string[] => rowsOf(items).flatMap((x) => (isGroup(x) ? x.panes.map((p) => p.view) : [x]))
export const groupsOf = (space: Space): SplitGroup[] => [...rowsOf(space.layout), ...space.tabLayout].filter(isGroup)
/** The Split View a view is part of in this space. */
export const groupOf = (space: Space, view: string | undefined): SplitGroup | undefined =>
  view ? groupsOf(space).find((g) => g.panes.some((p) => p.view === view)) : undefined

/** Shares that add up to 1. Shares that already do stay exactly as they are, so tidying twice changes nothing. */
export function share(panes: Pane[]): Pane[] {
  const good = panes.every((p) => Number.isFinite(p.w) && p.w > 0)
  const all = panes.map((p) => (good ? p.w : 1))
  const total = all.reduce((a, w) => a + w, 0)
  if (good && Math.abs(total - 1) < 0.001) return panes
  return panes.map((p, i) => ({ view: p.view, w: Math.round((all[i] / total) * 10000) / 10000 }))
}

/** Where each pane goes across `width`: whole pixels, with PANE_GAP between them. */
export function paneSpans(width: number, panes: Pane[]): { x: number; width: number }[] {
  const room = width - PANE_GAP * (panes.length - 1)
  let at = 0
  return panes.map((p, i) => {
    const x = Math.round(at * room)
    at += p.w
    const end = i === panes.length - 1 ? room : Math.round(at * room)
    return { x: x + PANE_GAP * i, width: Math.max(1, end - x) }
  })
}

/** The panes with `view` moved (or added) to `index`: what the page area shows while you drag it there. */
export function withPane(panes: Pane[], view: string, index: number): Pane[] {
  const own = panes.find((p) => p.view === view)
  const rest = panes.filter((p) => p.view !== view)
  const next = rest.map((p) => ({ ...p }))
  next.splice(Math.max(0, Math.min(index, rest.length)), 0, { view, w: own?.w ?? 1 / Math.max(1, rest.length) })
  return share(next)
}

/** The pane that takes over when `view` leaves its group: the next one (or the last); for an empty pane, the one it was opened from. */
export function neighbour(group: SplitGroup, view: string): string | undefined {
  const i = group.panes.findIndex((p) => p.view === view)
  const rest = group.panes.filter((p) => p.view !== view)
  return rest[Math.min(Math.max(0, isBlank(view) ? i - 1 : i), rest.length - 1)]?.view
}

function tidySpace(state: State, space: Space): Space {
  const favs = new Set(state.favoriteIds)
  const pins = new Set(space.appIds.filter((id) => state.apps[id] && !favs.has(id)))
  const temps = new Set(space.tabIds.filter((id) => state.tabs[id]))
  const active = state.activeView[space.id]
  const seen = new Set<string>()
  const clean = (items: Row[], members: Set<string>, favorites: boolean): Row[] =>
    items.flatMap((x): Row[] => {
      if (typeof x === 'string') {
        if (!members.has(x) || seen.has(x)) return []
        seen.add(x)
        return [x]
      }
      const own = new Set<string>()
      const panes = x.panes
        .filter(({ view }) => {
          if (seen.has(view) || own.has(view) || !(members.has(view) || isBlank(view) || (favorites && favs.has(view)))) return false
          own.add(view)
          return true
        })
        .slice(0, MAX_PANES)
      // A Split View left with one pane is an ordinary row again (a favorite has its tile already).
      if (panes.length < 2) {
        const last = panes[0]?.view
        if (!last || !members.has(last)) return []
        seen.add(last)
        return [last]
      }
      for (const p of panes) seen.add(p.view)
      const has = (v: string | undefined) => !!v && panes.some((p) => p.view === v)
      return [{ id: x.id, panes: share(panes), focus: has(active) ? active! : has(x.focus) ? x.focus : panes[0].view }]
    })
  const layout: Item[] = space.layout.flatMap((x): Item[] => (isFolder(x) ? [{ ...x, items: clean(x.items, pins, true) }] : clean([x], pins, true)))
  const tabLayout = clean(space.tabLayout, temps, false)
  // What has no place yet: new apps go below the others, new tabs on top.
  layout.push(...[...pins].filter((id) => !seen.has(id)))
  tabLayout.unshift(...[...temps].filter((id) => !seen.has(id)))
  return {
    ...space,
    layout,
    tabLayout,
    appIds: [...viewsOf(layout).filter((id) => pins.has(id)), ...space.appIds.filter((id) => state.apps[id] && favs.has(id))],
    tabIds: viewsOf(tabLayout).filter((id) => temps.has(id)),
  }
}

/** Make every space's arrangement show exactly what is in it. */
export function tidy(state: State): State {
  return { ...state, spaces: state.spaces.map((s) => tidySpace(state, s)) }
}

/** Without empty panes: what is remembered and synced. */
export function withoutBlanks(state: State): State {
  const drop = (x: Row): Row => (isGroup(x) ? { ...x, panes: x.panes.filter((p) => !isBlank(p.view)) } : x)
  const activeView = { ...state.activeView }
  const spaces = state.spaces.map((s) => {
    const at = activeView[s.id]
    if (isBlank(at)) activeView[s.id] = groupOf(s, at)?.panes.find((p) => !isBlank(p.view))?.view
    return { ...s, layout: s.layout.map((x): Item => (isFolder(x) ? { ...x, items: x.items.map(drop) } : drop(x))), tabLayout: s.tabLayout.map(drop) }
  })
  return tidy({ ...state, activeView, spaces })
}

/** Read an arrangement from a file or from the account, dropping anything of the wrong shape. */
export function readItems(raw: unknown, folders = true): Item[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((x: unknown): Item[] => {
    if (typeof x === 'string') return [x]
    if (!x || typeof x !== 'object') return []
    const o = x as Record<string, unknown>
    if (typeof o.id !== 'string') return []
    if (Array.isArray(o.panes)) {
      const panes = o.panes.flatMap((p: unknown): Pane[] => {
        const q = p as Partial<Pane> | null
        return q && typeof q === 'object' && typeof q.view === 'string' ? [{ view: q.view, w: typeof q.w === 'number' ? q.w : 0 }] : []
      })
      return [{ id: o.id, panes, focus: typeof o.focus === 'string' ? o.focus : '' }]
    }
    if (folders && Array.isArray(o.items)) {
      return [{ id: o.id, name: typeof o.name === 'string' ? o.name : '', open: o.open !== false, items: readItems(o.items, false) as Row[] }]
    }
    return []
  })
}
