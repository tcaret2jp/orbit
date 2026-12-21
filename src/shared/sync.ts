// What is synced between your computers: apps, spaces, favorites and a few settings (pure, so it can be tested).
// Each app and space is a record with the time it last changed, and a deleted one leaves a mark (so it is not
// brought back by a computer that still has it). Two computers' documents merge record by record: the newer wins.
// Temp tabs, which view is open, and how often you open each app stay on each computer.
import type { AppDef, Settings, Space, State } from './types'
import { normalize } from './model'

export interface AppData {
  name: string
  url: string
  favicon?: string
  muted?: boolean
  /** Where the app sits: a space id, or 'fav' for the favorites at the top. */
  place: string
  /** Its position there. */
  pos: number
}

export interface SpaceData {
  name: string
  icon: string
  color: string
  pos: number
}

export type SyncedSettings = Pick<Settings, 'badgeStyle' | 'muteAll' | 'sidebarHidden'>

export interface Rec<T> {
  /** When it last changed (ms). */
  t: number
  /** Deleted: kept as a mark so it stays deleted everywhere. */
  del?: true
  d?: T
}

export interface SyncDoc {
  v: 1
  apps: Record<string, Rec<AppData>>
  spaces: Record<string, Rec<SpaceData>>
  settings?: Rec<SyncedSettings>
}

export function emptyDoc(): SyncDoc {
  return { v: 1, apps: {}, spaces: {} }
}

/** JSON with object keys sorted: the database (jsonb) does not keep key order, so plain JSON cannot compare. */
export function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x,
  )
}

function same(a: unknown, b: unknown): boolean {
  return canon(a) === canon(b)
}

/** The synced part of a state, as plain data (without times). */
export function snapshot(state: State): { apps: Record<string, AppData>; spaces: Record<string, SpaceData>; settings: SyncedSettings } {
  const apps: Record<string, AppData> = {}
  const put = (a: AppDef, place: string, pos: number) => {
    if (apps[a.id]) return
    const d: AppData = { name: a.name, url: a.url, place, pos }
    if (a.favicon) d.favicon = a.favicon
    if (a.muted) d.muted = true
    apps[a.id] = d
  }
  state.favoriteIds.forEach((id, i) => state.apps[id] && put(state.apps[id], 'fav', i))
  for (const sp of state.spaces) sp.appIds.forEach((id, i) => state.apps[id] && put(state.apps[id], sp.id, i))
  // An app in no list (should not happen) still syncs, and lands in the first space.
  for (const a of Object.values(state.apps)) put(a, '', 0)
  const spaces: Record<string, SpaceData> = {}
  state.spaces.forEach((sp, i) => (spaces[sp.id] = { name: sp.name, icon: sp.icon, color: sp.color, pos: i }))
  const { badgeStyle, muteAll, sidebarHidden } = state.settings
  return { apps, spaces, settings: { badgeStyle, muteAll, sidebarHidden } }
}

function stamp<T>(cur: Record<string, T>, prev: Record<string, Rec<T>> | undefined, now: number, base: number): Record<string, Rec<T>> {
  const out: Record<string, Rec<T>> = {}
  for (const [id, d] of Object.entries(cur)) {
    const p = prev?.[id]
    out[id] = p && !p.del && same(p.d, d) ? p : { t: prev ? now : base, d }
  }
  if (prev) {
    for (const [id, p] of Object.entries(prev)) {
      if (out[id]) continue
      out[id] = p.del ? p : { t: now, del: true }
    }
  }
  return out
}

/**
 * This computer's document: records that did not change since `prev` (the last synced document) keep their
 * time, changed ones get `now`, and ones gone since get a deleted mark. With no `prev` (the first login on this
 * computer) everything gets `base`: 0 lets your account win where both have the same thing (the 👋 Default space).
 */
export function stateToDoc(state: State, prev: SyncDoc | undefined, now: number, base = 0): SyncDoc {
  const snap = snapshot(state)
  const doc: SyncDoc = { v: 1, apps: stamp(snap.apps, prev?.apps, now, base), spaces: stamp(snap.spaces, prev?.spaces, now, base) }
  const ps = prev?.settings
  doc.settings = ps && same(ps.d, snap.settings) ? ps : { t: prev ? now : base, d: snap.settings }
  return doc
}

function newer<T>(a: Rec<T> | undefined, b: Rec<T> | undefined): Rec<T> | undefined {
  if (!a) return b
  if (!b) return a
  if (a.t !== b.t) return a.t > b.t ? a : b
  // The same moment: a deletion wins, then the larger data, so every computer picks the same one.
  if (!!a.del !== !!b.del) return a.del ? a : b
  return canon(a.d) >= canon(b.d) ? a : b
}

function mergeMap<T>(a: Record<string, Rec<T>>, b: Record<string, Rec<T>>): Record<string, Rec<T>> {
  const out: Record<string, Rec<T>> = {}
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) out[id] = newer(a[id], b[id])!
  return out
}

export function mergeDocs(a: SyncDoc, b: SyncDoc | undefined): SyncDoc {
  if (!b) return a
  const doc: SyncDoc = { v: 1, apps: mergeMap(a.apps ?? {}, b.apps ?? {}), spaces: mergeMap(a.spaces ?? {}, b.spaces ?? {}) }
  const settings = newer(a.settings, b.settings)
  if (settings) doc.settings = settings
  return doc
}

export function sameDoc(a: SyncDoc | undefined, b: SyncDoc | undefined): boolean {
  return same(a, b)
}

const byPos = <T extends { pos: number }>([ia, a]: [string, T], [ib, b]: [string, T]) => a.pos - b.pos || (ia < ib ? -1 : ia > ib ? 1 : 0)

/**
 * Make a state show the document: its apps, spaces, favorites and settings. What stays on this computer is
 * kept: temp tabs (in spaces still there), which view is open, how often you opened each app.
 */
export function applyDoc(state: State, doc: SyncDoc): State {
  const liveSpaces = Object.entries(doc.spaces)
    .filter(([, r]) => !r.del && r.d)
    .map(([id, r]) => [id, r.d!] as [string, SpaceData])
    .sort(byPos)
  const liveApps = Object.entries(doc.apps)
    .filter(([, r]) => !r.del && r.d)
    .map(([id, r]) => [id, r.d!] as [string, AppData])
    .sort(byPos)
  const deletedApps = new Set(Object.entries(doc.apps).filter(([, r]) => r.del).map(([id]) => id))
  const deletedSpaces = new Set(Object.entries(doc.spaces).filter(([, r]) => r.del).map(([id]) => id))

  // Apps: the document's, keeping this computer's counts; local ones the document does not know yet stay.
  const apps: Record<string, AppDef> = {}
  for (const [id, d] of liveApps) {
    const old = state.apps[id]
    const a: AppDef = { ...old, id, name: d.name, url: d.url }
    if (d.favicon) a.favicon = d.favicon
    else delete a.favicon
    if (d.muted) a.muted = true
    else delete a.muted
    apps[id] = a
  }
  for (const [id, a] of Object.entries(state.apps)) if (!apps[id] && !deletedApps.has(id) && !doc.apps[id]) apps[id] = a

  // Spaces: the document's in its order, then local ones it does not know yet.
  const local = new Map(state.spaces.map((s) => [s.id, s]))
  const spaces: Space[] = liveSpaces.map(([id, d]) => ({ id, name: d.name, icon: d.icon, color: d.color, appIds: [], tabIds: local.get(id)?.tabIds ?? [] }))
  for (const s of state.spaces) if (!doc.spaces[s.id] && !deletedSpaces.has(s.id)) spaces.push({ ...s, appIds: [] })
  if (spaces.length === 0) spaces.push(...normalize(undefined).spaces)

  const favoriteIds: string[] = state.favoriteIds.filter((id) => apps[id] && !doc.apps[id])
  const homeless: string[] = []
  for (const [id, d] of liveApps) {
    if (d.place === 'fav') favoriteIds.push(id)
    else {
      const sp = spaces.find((s) => s.id === d.place)
      if (sp) sp.appIds.push(id)
      else homeless.push(id)
    }
  }
  // Apps only this computer has yet stay where they are.
  for (const s of state.spaces) {
    for (const id of s.appIds) {
      if (!apps[id] || doc.apps[id]) continue
      const sp = spaces.find((x) => x.id === s.id)
      if (sp) sp.appIds.push(id)
      else homeless.push(id)
    }
  }
  // An app whose space was deleted elsewhere meanwhile goes to the first space rather than vanish.
  spaces[0].appIds.push(...homeless.filter((id) => !spaces.some((s) => s.appIds.includes(id)) && !favoriteIds.includes(id)))

  // Tabs in spaces that are gone close; normalize drops tabs of deleted apps and stale selections.
  const keptTabs = new Set(spaces.flatMap((s) => s.tabIds))
  const tabs = Object.fromEntries(Object.entries(state.tabs).filter(([id]) => keptTabs.has(id)))
  const settings = doc.settings?.d ? { ...state.settings, ...doc.settings.d } : state.settings
  return normalize({ ...state, apps, tabs, spaces, favoriteIds, settings })
}

/** A state with nothing of yours in it yet (a new install): your account's document simply replaces it. */
export function isPristine(state: State): boolean {
  return Object.keys(state.apps).length === 0 && state.spaces.length === 1 && state.spaces[0].id === 'space-default'
}
