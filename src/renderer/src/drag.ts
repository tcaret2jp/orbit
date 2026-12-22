// Dragging in the sidebar: moving rows, Split Views and folders, and putting pages side by side. One drag at a time,
// followed with pointer events (they keep coming over the pages, which are views of their own above this one).
import { useEffect, useState } from 'preact/hooks'
import type { Command } from '../../shared/ipc'
import type { Item, Pane, State } from '../../shared/types'
import { activeSpace, sidebarWidthFor } from '../../shared/model'
import { foldersOf, groupOf, groupsOf, isFolder, keyOf, MAX_PANES, share, viewsOf, withPane } from '../../shared/layout'
import { canMix, canPin, currentPanes } from '../../shared/split'
import { orbit, type Snapshot } from './store'

const send = (cmd: Command) => orbit().send(cmd)
const FLOAT = new URLSearchParams(location.search).has('float')

/** What is dragged. `from`: a favorite's tile, a row or pane of one view, or a whole item (Split View by its dots, folder). */
export interface Dragged {
  key: string
  from: 'tile' | 'view' | 'item'
}

type Drop =
  | { kind: 'join'; target: string; index: number }
  | { kind: 'place'; list: string; before?: string }
  | { kind: 'favorite'; index: number }

/** The drag as it is drawn. */
export interface DragView {
  what: Dragged
  x: number
  y: number
  /** A row it would go together with, or a folder it would go into. */
  onto?: string
  /** The line between two rows: px from the top of the list, and whether it is a folder's (indented). */
  line?: { top: number; inside: boolean }
  /** The line between two segments of a Split View. */
  insert?: { group: string; left: number }
  /** The place among the favorites. */
  favorite?: number
}

let current: DragView | undefined
const listeners = new Set<() => void>()
const show = (d: DragView | undefined) => {
  current = d
  for (const f of listeners) f()
}

export function useDragView(): DragView | undefined {
  const [, redraw] = useState(0)
  useEffect(() => {
    const f = () => redraw((n) => n + 1)
    listeners.add(f)
    return () => void listeners.delete(f)
  }, [])
  return current
}

/** True just after a drag, so the click that ends it does nothing. */
let swallow = false
window.addEventListener('click', (e) => {
  if (!swallow) return
  swallow = false
  e.stopPropagation()
  e.preventDefault()
}, true)

/** A row is held down: a quick pull can leave the sidebar before it counts as a drag. */
let held = false
export const isHeld = (): boolean => held

export function startDrag(e: PointerEvent, what: Dragged, latest: () => Snapshot): void {
  swallow = false
  const at = e.target as HTMLElement
  if (e.button !== 0 || current || at.closest('button, input')) return
  held = true
  const x0 = e.clientX
  const y0 = e.clientY
  let drop: Drop | undefined
  let preview = ''
  const setPreview = (p: { panes: Pane[]; view: string } | undefined) => {
    const next = JSON.stringify(p) ?? 'none'
    if (next === preview) return
    preview = next
    send({ type: 'drag', on: true, preview: p })
  }
  const move = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return
    if (!current) {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return
      document.body.setPointerCapture(e.pointerId)
      document.body.classList.add('dragging')
    }
    const r = over(latest(), what, m.clientX, m.clientY)
    drop = r.drop
    setPreview(r.preview)
    show({ what, x: m.clientX, y: m.clientY, ...r.view })
  }
  const end = (ok: boolean) => {
    held = false
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', cancel)
    window.removeEventListener('keydown', key, true)
    if (!current) return
    document.body.classList.remove('dragging')
    swallow = true
    setTimeout(() => (swallow = false))
    if (ok && drop?.kind === 'join') send({ type: 'join', view: what.key, target: drop.target, index: drop.index })
    else if (ok && drop?.kind === 'place') send({ type: 'place', item: what.key, list: drop.list, before: drop.before, unpin: what.from === 'tile' })
    else if (ok && drop?.kind === 'favorite') send({ type: 'favoriteAt', appId: what.key, index: drop.index })
    send({ type: 'drag', on: false })
    show(undefined)
  }
  const up = (m: PointerEvent) => m.pointerId === e.pointerId && end(true)
  const cancel = (m: PointerEvent) => m.pointerId === e.pointerId && end(false)
  const key = (k: KeyboardEvent) => {
    if (k.key !== 'Escape') return
    k.stopPropagation()
    end(false)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', cancel)
  window.addEventListener('keydown', key, true)
}

interface Over {
  drop?: Drop
  preview?: { panes: Pane[]; view: string }
  view: Pick<DragView, 'onto' | 'line' | 'insert' | 'favorite'>
}

/** What letting go here would do. */
function over(snap: Snapshot, what: Dragged, x: number, y: number): Over {
  const { state, runtime } = snap
  const space = activeSpace(state)
  const single = what.from !== 'item'
  const panes = currentPanes(state)
  const rest = panes.filter((p) => p.view !== what.key)
  const joins = (views: string[]) => single && views.length > 0 && views.length < MAX_PANES && canMix(state, [what.key, ...views])

  // Over the page: the panes make room there. Slots of equal share, so they stay put while the panes move.
  const width = runtime.windowWidth || window.innerWidth
  const sidebar = sidebarWidthFor(state.settings.sidebarWidth, width)
  // Hidden, the sidebar is a page of its own (float); in the window's page there is none then.
  if (x > (state.settings.sidebarHidden && !FLOAT ? 0 : sidebar)) {
    if (!joins(rest.map((p) => p.view))) return { view: {} }
    const left = state.settings.sidebarHidden ? 8 : sidebar
    const across = (x - left) / Math.max(1, width - left - 8 - runtime.panelSpace)
    const index = Math.max(0, Math.min(rest.length, Math.floor(across * (rest.length + 1))))
    const target = groupOf(space, rest[0].view)?.id ?? rest[0].view
    return { drop: { kind: 'join', target, index }, preview: { panes: withPane(panes, what.key, index), view: what.key }, view: {} }
  }

  const hit = document.elementFromPoint(Math.max(0, x), y) as HTMLElement | null
  /** Inside the middle of a row: together with it. Nearer its edges, or between rows: moved there. */
  const middle = (n: HTMLElement, edge: number) => {
    const b = n.getBoundingClientRect()
    return y > b.top + b.height * edge && y < b.bottom - b.height * edge
  }
  const row = hit?.closest<HTMLElement>('[data-item]')
  const item = row?.dataset.item
  const favorite = state.favoriteIds.includes(what.key)
  const folder = foldersOf(space).find((f) => f.id === item)
  const group = groupsOf(space).find((g) => g.id === item)
  const dragged = itemOf(state, what)
  const pinnable = viewsOf([dragged]).every((v) => canPin(state, v))

  if (row && folder && !isFolder(dragged) && pinnable && !(favorite && what.from !== 'tile') && middle(row, 0.22)) {
    return { drop: { kind: 'place', list: folder.id }, view: { onto: folder.id } }
  }
  if (row && group && single && middle(row, 0.2)) {
    const segs = [...row.querySelectorAll<HTMLElement>('[data-seg]')].filter((n) => n.dataset.seg !== what.key)
    if (joins(segs.map((n) => n.dataset.seg!))) {
      const index = segs.filter((n) => {
        const b = n.getBoundingClientRect()
        return x > b.left + b.width / 2
      }).length
      const ref = segs[index]
      const last = segs[segs.length - 1]
      const left = ref ? ref.offsetLeft - 1.5 : last.offsetLeft + last.offsetWidth + 1.5
      const onScreen = panes.length > 1 && group.panes.some((p) => p.view === panes[0].view)
      return {
        drop: { kind: 'join', target: group.id, index },
        preview: onScreen ? { panes: withPane(panes, what.key, index), view: what.key } : undefined,
        view: { insert: { group: group.id, left } },
      }
    }
  }
  if (row && item && !group && !folder && item !== what.key && middle(row, 0.3) && joins([item])) {
    return { drop: { kind: 'join', target: item, index: 1 }, view: { onto: item } }
  }
  // Only apps can be favorites (a tab has no login of its own to share).
  if (single && state.apps[what.key] && hit?.closest('.favorites, .pin-box')) {
    const tiles = [...document.querySelectorAll<HTMLElement>('.favorites .tile')]
    const others = tiles.filter((n) => n.dataset.app !== what.key)
    const before = (n: HTMLElement) => {
      const b = n.getBoundingClientRect()
      return y > b.bottom || (y > b.top && x > b.left + b.width / 2)
    }
    return { drop: { kind: 'favorite', index: others.filter(before).length }, view: { favorite: tiles.filter(before).length } }
  }
  if (hit?.closest('.scroll, .spacebar')) {
    const slot = slotAt(state, what, dragged, y)
    if (!slot) return { view: {} }
    // Taken out of the Split View on screen: the others close up at once.
    const out = single && rest.length > 0 && rest.length < panes.length
    return { drop: slot.drop, preview: out ? { panes: share(rest), view: what.key } : undefined, view: { line: slot.line } }
  }
  return { view: {} }
}

function itemOf(state: State, what: Dragged): Item {
  if (what.from !== 'item') return what.key
  const space = activeSpace(state)
  return [...space.layout, ...space.tabLayout, ...foldersOf(space).flatMap((f) => f.items)].find((x) => keyOf(x) === what.key) ?? what.key
}

/** The place between rows nearest to y, and whose list it is in. Apps stay above the divider; a tab may go up and become one. */
function slotAt(state: State, what: Dragged, dragged: Item, y: number): { drop: Drop; line: { top: number; inside: boolean } } | undefined {
  const scroll = document.querySelector<HTMLElement>('.scroll')
  const divider = scroll?.querySelector<HTMLElement>('.divider')
  if (!scroll || !divider) return undefined
  const views = viewsOf([dragged])
  const block = isFolder(dragged)
  const app = block || views.some((v) => state.apps[v])
  const up = views.every((v) => canPin(state, v)) && (app || y < divider.getBoundingClientRect().top)
  const all = [...scroll.querySelectorAll<HTMLElement>('[data-item]')].map((n) => {
    const box = n.getBoundingClientRect()
    return { n, key: n.dataset.item!, list: n.dataset.list!, folder: n.dataset.folder, top: box.top, bottom: box.bottom, last: n }
  })
  const rows = all.filter((r) => (r.list !== 'tabs') === up && (!block || r.list === 'apps'))
  // A folder goes past other folders as whole blocks.
  if (block) {
    for (const r of rows) {
      const inside = all.filter((q) => q.list === r.key)
      const end = inside[inside.length - 1]
      if (end) [r.last, r.bottom] = [end.n, end.bottom]
    }
  }
  const next = rows.find((r) => y <= (r.top + r.bottom) / 2)
  const prev = rows[(next ? rows.indexOf(next) : rows.length) - 1]
  const inFolder = (list: string) => list !== 'apps' && list !== 'tabs'
  let list = next?.list ?? (up ? 'apps' : 'tabs')
  let before = next?.key
  // Just under a folder's name or its last row: still in the folder.
  if (!block && prev && !(next && inFolder(next.list)) && y < prev.bottom + 1) {
    if (inFolder(prev.list)) [list, before] = [prev.list, undefined]
    else if (prev.folder === 'open') [list, before] = [prev.key, undefined]
  }
  // A favorite's pane going to the list only leaves its Split View.
  if (what.from === 'view' && state.favoriteIds.includes(what.key) && !groupOf(activeSpace(state), what.key)) return undefined
  const top = prev ? prev.last.offsetTop + prev.last.offsetHeight + 1 : next ? next.n.offsetTop - 1 : up ? divider.offsetTop - 4 : divider.offsetTop + 8
  return { drop: { kind: 'place', list, before }, line: { top, inside: inFolder(list) } }
}
