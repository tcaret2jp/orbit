// The sidebar, laid out like Arc: controls, URL, favorites, the space's pinned apps, temp tabs, space switcher.
// With ?float=1 this page is the hidden sidebar sliding in over the page instead.
import { render } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Command } from '../../shared/ipc'
import type { Folder, Row, Settings, SplitGroup, State, ViewInfo } from '../../shared/types'
import { activeSpace, byUse, currentView, internalPage, isLightColor, loginApp, SIDEBAR_MAX, SIDEBAR_MIN, sidebarWidthFor, STAGE_BG } from '../../shared/model'
import { groupOf, isBlank, isFolder, isGroup, keyOf, MAX_PANES, PANE_GAP, rowsOf, viewsOf } from '../../shared/layout'
import { currentPanes, dragDivider, shownIn } from '../../shared/split'
import { recommendationsFor, siteOf } from '../../shared/recommend'
import { newSwipe, swipeStep, type Swipe } from '../../shared/logic'
import { Flyer, Stage, type Launch, type Satellite } from './Stage'
import { Favicon, FolderIcon, Icon, LockIcon } from './Icon'
import { isHeld, startDrag, useDragView, type Dragged } from './drag'
import { PinnedExtensions } from './Extensions'
import { hostOf, orbit, useOrbit, type Snapshot } from './store'
import './styles.css'

const send = (cmd: Command) => orbit().send(cmd)
const FLOAT = new URLSearchParams(location.search).has('float')

/** The sidebar width drawn now: narrow windows shrink it so the page keeps room. */
function sidebarWidthOf(snap: Snapshot): number {
  const w = snap.runtime.windowWidth || window.innerWidth
  return sidebarWidthFor(snap.state.settings.sidebarWidth, w)
}

function Unread({ n, settings }: { n: number; settings: Settings }) {
  if (n <= 0) return null
  return settings.badgeStyle === 'number' ? <span class="badge num">{n > 99 ? '99+' : n}</span> : <span class="badge dot" />
}

/** A view's icon and name, wherever it is shown. */
function faceOf(snap: Snapshot, id: string): { name: string; favicon?: string; own: boolean } {
  const { state, runtime } = snap
  const v = runtime.views[id]
  const app = state.apps[id]
  if (app) return { name: app.name, favicon: v?.favicon ?? app.favicon, own: false }
  const tab = state.tabs[id]
  if (!tab) return { name: '', own: false }
  if (internalPage(tab.url)) return { name: '設定', own: true }
  return { name: v?.title || tab.title || hostOf(tab.url), favicon: v?.favicon ?? tab.favicon, own: false }
}

function Face({ snap, id, size }: { snap: Snapshot; id: string; size?: number }) {
  const f = faceOf(snap, id)
  if (isBlank(id)) return <Icon name="plus" />
  return f.own ? <Icon name="gear" /> : <Favicon src={f.favicon} label={f.name} size={size} />
}

/** Rows slide from where they were when their order changes (a drop, a folder opening), within the same space. */
function useGlide(root: { current: HTMLElement | null }, space: string, order: string): void {
  const last = useRef<{ space: string; order: string; at: Map<string, { x: number; y: number }> } | undefined>(undefined)
  useLayoutEffect(() => {
    const was = last.current
    if (was?.space === space && was.order === order) return
    const at = new Map<string, { x: number; y: number }>()
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    for (const n of root.current?.querySelectorAll<HTMLElement>('[data-glide]') ?? []) {
      const key = n.dataset.glide!
      const to = { x: n.offsetLeft, y: n.offsetTop }
      at.set(key, to)
      if (!was || was.space !== space || still) continue
      const from = was.at.get(key)
      const how = { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' }
      if (!from) n.animate([{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], how)
      else if (from.x !== to.x || from.y !== to.y) n.animate([{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` }, { transform: 'none' }], how)
    }
    last.current = { space, order, at }
  })
}

/** A folder's name while you type it. Enter or clicking elsewhere keeps it, Esc does not. */
function FolderName({ folder }: { folder: Folder }) {
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
    input.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const finish = (keep: boolean) => {
    if (done.current) return
    done.current = true
    send({ type: 'updateFolder', id: folder.id, name: keep ? (input.current?.value ?? '') : folder.name })
  }
  return (
    <input
      ref={input}
      defaultValue={folder.name}
      aria-label="フォルダの名前"
      spellcheck={false}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.isComposing) return
        if (e.key === 'Enter' || e.key === 'Escape') finish(e.key === 'Enter')
      }}
    />
  )
}

/** What is being dragged, beside the pointer. */
function Ghost({ snap }: { snap: Snapshot }) {
  const drag = useDragView()
  if (!drag) return null
  const space = activeSpace(snap.state)
  const { what, x, y } = drag
  const item = what.from === 'item' ? [...space.layout, ...rowsOf(space.layout), ...space.tabLayout].find((i) => keyOf(i) === what.key) : what.key
  if (!item) return null
  return (
    <div class="ghost" style={{ transform: `translate(${x + 10}px, ${y - 19}px)` }}>
      {isFolder(item) ? (
        <>
          <FolderIcon open={false} />
          <span class="label">{item.name}</span>
        </>
      ) : isGroup(item) ? (
        item.panes.map((p) => <Face key={p.view} snap={snap} id={p.view} />)
      ) : (
        <>
          <Face snap={snap} id={item} />
          <span class="label">{faceOf(snap, item).name}</span>
        </>
      )}
    </div>
  )
}

/** The view the URL field and back/forward act on: the focused pane in Split View. */
function focusedOf(snap: Snapshot): string | undefined {
  return snap.runtime.focusedViewId ?? currentView(snap.state)
}

/** The URL the URL field shows; '' on the Orbit screen or before anything loads. */
function urlOf(snap: Snapshot): string {
  const id = focusedOf(snap)
  if (!id || snap.runtime.home) return ''
  return snap.runtime.views[id]?.url || snap.state.apps[id]?.url || snap.state.tabs[id]?.url || ''
}

function SidebarToggle({ pin }: { pin?: boolean }) {
  return (
    <button class={`icon ${pin ? 'pin' : ''}`} title={pin ? 'サイドバーを固定する (⌘S)' : 'サイドバーを隠す・出す (⌘S)'} onClick={() => send({ type: 'toggleSidebar' })}>
      <Icon name="sidebar" />
    </button>
  )
}

function SplitButton({ full }: { full: boolean }) {
  return (
    <button class="icon split-button" title="横に画面を足す (⌘⇧=)" disabled={full} onClick={() => send({ type: 'addPane' })}>
      <Icon name="addPane" />
    </button>
  )
}

function NavButtons({ cur }: { cur: ViewInfo | undefined }) {
  return (
    <>
      <button class="icon" title="戻る (⌘[)" disabled={!cur?.canGoBack} onClick={() => send({ type: 'back' })}>
        <Icon name="back" />
      </button>
      <button class="icon" title="進む (⌘])" disabled={!cur?.canGoForward} onClick={() => send({ type: 'forward' })}>
        <Icon name="forward" />
      </button>
      <button class="icon reload-button" title="再読み込み (⌘R)" onClick={() => send({ type: 'reload' })}>
        <Icon name="reload" />
      </button>
    </>
  )
}

function UrlButton({ snap }: { snap: Snapshot }) {
  const { runtime } = snap
  const focused = focusedOf(snap)
  const cur = focused ? runtime.views[focused] : undefined
  const url = urlOf(snap)
  const label = internalPage(url) ? url.replace(/#.*$/, '') : hostOf(url)
  return (
    <button class="url" title={url ? `${url}\nクリックで URL を変える` : 'URL を変える'} onClick={() => send({ type: 'openOverlay', mode: { kind: 'command', editUrl: true } })}>
      {cur?.loading ? <span class="spinner" /> : snap.runtime.site && /^https?:/.test(url) && <LockIcon secure={snap.runtime.site.secure} />}
      <span class="label">{label || 'アプリを選ぶ'}</span>
    </button>
  )
}

/** 🔗 next to the URL: copies it, and says so for a moment. */
function CopyUrl({ snap }: { snap: Snapshot }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const disabled = !urlOf(snap)
  return (
    <button
      class={`icon copy-url ${copied ? 'copied' : ''}`}
      title="URL をコピー"
      disabled={disabled}
      onClick={() => {
        send({ type: 'copyUrl' })
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1400)
      }}
    >
      {copied ? <span class="emoji">✓</span> : <Icon name="link" size={17} />}
      {copied && <span class="copied-tip">コピーしました</span>}
    </button>
  )
}

/** Arc's site controls, next to 🔗: a popover with sharing, extensions, Picture-in-Picture, camera and microphone, zoom.
 *  In the sidebar it opens to the right from the URL field's left edge; in the top bar, to the left from the button. */
function SiteControls({ snap, where }: { snap: Snapshot; where: 'sidebar' | 'topbar' }) {
  const url = urlOf(snap)
  const web = /^https?:/.test(url)
  const open = snap.overlay.kind === 'site'
  return (
    <button
      class={`icon site-controls ${open ? 'active' : ''}`}
      title="このサイトの設定"
      disabled={!web}
      onClick={(e) => {
        if (open) return send({ type: 'closeOverlay' })
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const field = (e.currentTarget as HTMLElement).closest('.urlbar')?.getBoundingClientRect()
        if (where === 'sidebar' && field) send({ type: 'siteControls', x: field.left, y: field.bottom + 6, align: 'left' })
        else send({ type: 'siteControls', x: r.right, y: r.bottom + 6, align: 'right' })
      }}
    >
      <Icon name="controls" size={17} />
    </button>
  )
}

/** Arc's toolbar across the window, shown only while the sidebar is hidden: controls, the URL, Split View. */
function TopBar({ snap }: { snap: Snapshot }) {
  const { state, runtime } = snap
  const focused = focusedOf(snap)
  const cur = focused ? runtime.views[focused] : undefined
  const isMac = runtime.platform === 'darwin'
  return (
    <div class={`windowbar ${isMac ? 'mac' : ''}`}>
      <div class="windowbar-left">
        <SidebarToggle />
        <NavButtons cur={cur} />
      </div>
      <div class="windowbar-center">
        <CopyUrl snap={snap} />
        <UrlButton snap={snap} />
        <SiteControls snap={snap} where="topbar" />
      </div>
      <div class="windowbar-right">
        <PinnedExtensions snap={snap} where="topbar" />
        <SplitButton full={currentPanes(state).length >= MAX_PANES} />
      </div>
    </div>
  )
}

/** An app's favicon in the sidebar: clicking it takes the app back to its registered URL (Arc's pinned tabs do this). */
function HomeFavicon({ id, src, label, away, size }: { id: string; src?: string; label: string; away: boolean; size?: number }) {
  return (
    <span
      class={`home-hit ${away ? 'away' : ''}`}
      title={away ? `${label} のトップに戻る` : undefined}
      onClick={(e) => {
        e.stopPropagation()
        send({ type: 'goHome', appId: id })
      }}
    >
      <Favicon src={src} label={label} size={size} />
    </span>
  )
}

/** The sidebar. `floating`: slid in over the page while hidden, without the URL (it stays in the top bar). */
function Sidebar({ snap, floating = false }: { snap: Snapshot; floating?: boolean }) {
  const drag = useDragView()
  const latest = useRef(snap)
  latest.current = snap
  const root = useRef<HTMLDivElement>(null)
  const wheel = useRef<Swipe>(newSwipe())
  const { state, runtime } = snap
  const space = activeSpace(state)
  // Changing space slides the space's own apps and tabs in from the side it came from; the favorites above stay put,
  // which is what shows they belong to every space.
  const spaceIndex = state.spaces.findIndex((x) => x.id === state.activeSpaceId)
  const lastIndex = useRef(spaceIndex)
  const slide = useRef<'' | 'from-right' | 'from-left'>('')
  if (lastIndex.current !== spaceIndex) {
    slide.current = spaceIndex > lastIndex.current ? 'from-right' : 'from-left'
    lastIndex.current = spaceIndex
  }
  const current = currentView(state)
  const together = current ? groupOf(space, current) : undefined
  // The URL field and back/forward follow the focused pane in Split View.
  const focused = runtime.focusedViewId ?? current
  const info = (id: string): ViewInfo | undefined => runtime.views[id]
  // On the Orbit screen nothing is open yet, so nothing is lit.
  const onClass = (id: string) => (runtime.home ? '' : current === id ? 'on' : together?.panes.some((p) => p.view === id) ? 'on split' : '')
  const isMac = runtime.platform === 'darwin'
  const cur = focused ? info(focused) : undefined
  const width = sidebarWidthOf(snap)

  // Two-finger swipe across the sidebar changes space, like Arc.
  const onWheel = (e: WheelEvent) => {
    // One swipe changes one space: the trackpad's momentum afterwards does not spin on through more.
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const { swipe, shift } = swipeStep(wheel.current, e.deltaX, e.timeStamp)
    wheel.current = swipe
    if (shift) send({ type: 'shiftSpace', delta: shift })
  }

  useGlide(root, space.id, JSON.stringify([state.favoriteIds, space.layout, space.tabLayout, current]))

  const hold = (what: Dragged) => ({
    onPointerDown: (e: PointerEvent) => {
      // Of nested parts (a segment in its row) the inner one is held.
      e.stopPropagation()
      startDrag(e, what, () => latest.current)
    },
  })
  const lifted = (key: string) => (drag?.what.key === key ? 'lifted' : '')
  /** Pointing at a pane's part of the sidebar lights up the pane. */
  const point = (id: string) => ({
    onPointerEnter: () => !drag && together?.panes.some((p) => p.view === id) && send({ type: 'hover', view: id }),
    onPointerLeave: () => !drag && runtime.hovered === id && send({ type: 'hover' }),
  })
  const act = (id: string) => ({
    onClick: () => send({ type: 'selectView', viewId: id }),
    onAuxClick: (e: MouseEvent) => e.button === 1 && state.tabs[id] && send({ type: 'closeTab', tabId: id }),
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault()
      send({ type: 'contextMenu', target: state.apps[id] ? 'app' : 'tab', id })
    },
  })

  const viewRow = (id: string, list: string) => {
    const app = state.apps[id]
    const tab = state.tabs[id]
    const v = info(id)
    const face = faceOf(snap, id)
    return (
      <div
        key={id}
        data-item={id}
        data-list={list}
        data-glide={id}
        data-app={app?.id}
        data-site={app && siteOf(app.url)}
        class={`row ${app ? '' : 'tab'} ${onClass(id)} ${lifted(id)} ${drag?.onto === id ? 'onto' : ''}`}
        title={app ? app.name : face.own ? 'Orbit の設定' : `${face.name}\n${loginApp(state, tab.appId)?.name ?? ''} のログイン`}
        {...act(id)}
        {...hold({ key: id, from: 'view' })}
      >
        {app ? <HomeFavicon id={id} src={face.favicon} label={app.name} away={!!v?.away} /> : <Face snap={snap} id={id} />}
        <span class="label">
          {app && v?.away && <span class="away-slash">/ </span>}
          {face.name}
        </span>
        <Unread n={v?.unread ?? 0} settings={state.settings} />
        {tab && (
          <button
            class="icon close"
            title="閉じる (⌘W)"
            onClick={(e) => {
              e.stopPropagation()
              send({ type: 'closeTab', tabId: id })
            }}
          >
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
    )
  }

  /** A Split View: one row, a miniature of its panes (their order, widths and the one you are in). */
  const groupRow = (g: SplitGroup, list: string) => {
    const on = !runtime.home && together?.id === g.id
    return (
      <div
        key={g.id}
        data-item={g.id}
        data-list={list}
        data-glide={g.id}
        class={`group-row ${on ? 'on' : ''} ${g.panes.length === 2 ? 'two' : ''} ${lifted(g.id)}`}
      >
        <span class="handle" {...hold({ key: g.id, from: 'item' })}>
          <svg width="6" height="14" viewBox="0 0 6 14" fill="currentColor" aria-hidden="true">
            <path d="M0 1h2v2H0zM4 1h2v2H4zM0 6h2v2H0zM4 6h2v2H4zM0 11h2v2H0zM4 11h2v2H4z" />
          </svg>
        </span>
        {g.panes.map((p) => {
          const id = p.view
          const app = state.apps[id]
          return (
            <div
              key={id}
              data-seg={id}
              data-app={app?.id}
              data-site={app && siteOf(app.url)}
              class={`seg ${on && current === id ? 'focus' : ''} ${on && runtime.hovered === id ? 'linked' : ''} ${isBlank(id) ? 'blank' : ''} ${lifted(id)}`}
              style={{ flexGrow: p.w }}
              title={faceOf(snap, id).name}
              {...act(id)}
              {...hold({ key: id, from: 'view' })}
              {...point(id)}
            >
              <Face snap={snap} id={id} />
              <span class="label">{faceOf(snap, id).name}</span>
              <Unread n={info(id)?.unread ?? 0} settings={state.settings} />
              <button
                class="icon close"
                aria-label="閉じる"
                onClick={(e) => {
                  e.stopPropagation()
                  send({ type: 'closePane', view: id })
                }}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          )
        })}
        {drag?.insert?.group === g.id && <i class="insert" style={{ left: `${drag.insert.left}px` }} />}
      </div>
    )
  }

  const row = (x: Row, list: string) => (isGroup(x) ? groupRow(x, list) : viewRow(x, list))

  const folderRows = (f: Folder) => {
    const shown = shownIn(f.items, f.open, runtime.home ? undefined : current)
    const hidden = viewsOf(f.items.filter((x) => !shown.includes(x)))
    const unread = hidden.reduce((n, id) => n + (info(id)?.unread ?? 0), 0)
    return (
      <>
        <div
          key={f.id}
          data-item={f.id}
          data-list="apps"
          data-folder={f.open ? 'open' : 'closed'}
          data-glide={f.id}
          class={`row folder ${f.open ? 'open' : ''} ${lifted(f.id)} ${drag?.onto === f.id ? 'onto' : ''}`}
          aria-expanded={f.open}
          onClick={() => runtime.naming !== f.id && send({ type: 'updateFolder', id: f.id, open: !f.open })}
          onContextMenu={(e) => {
            e.preventDefault()
            send({ type: 'contextMenu', target: 'folder', id: f.id })
          }}
          {...hold({ key: f.id, from: 'item' })}
        >
          <FolderIcon open={f.open} />
          {runtime.naming === f.id ? <FolderName folder={f} /> : <span class="label">{f.name}</span>}
          <Unread n={unread} settings={state.settings} />
        </div>
        {shown.length > 0 && (
          <div key={`${f.id}-in`} class="folder-items">
            {shown.map((x) => row(x, f.id))}
          </div>
        )}
      </>
    )
  }

  return (
    <div class={`sidebar ${isMac && !floating ? 'mac' : ''} ${floating ? 'floating' : ''}`} style={{ width: `${width}px` }} onWheel={onWheel} ref={root}>
      {/* Floating, the top bar keeps the controls and the URL; the pin sits in the space bar at the bottom instead. */}
      {!floating && (
        <>
          <div class="topbar">
            {/* Like Arc: sidebar, back, forward, reload, always all four (Split View is ⌘⇧= and in the top bar). */}
            <SidebarToggle />
            <span class="grow" />
            <NavButtons cur={cur} />
          </div>
          {/* Like Arc: one rounded field, the domain on the left, its buttons inside on the right. */}
          <div class="urlbar">
            <UrlButton snap={snap} />
            <CopyUrl snap={snap} />
            <SiteControls snap={snap} where="sidebar" />
          </div>
          <PinnedExtensions snap={snap} where="sidebar" />
        </>
      )}

      {/* Favorites are one pool shared by every space, so the shelf stays even when empty and takes a drop. */}
      {state.favoriteIds.length === 0 ? (
        <div class="pin-box" data-over={drag?.favorite !== undefined ? '' : undefined}>
          <Icon name="star" size={18} />
          <strong>Pin to Favorites</strong>
          <p>
            ドラッグしたアプリは
            <br />
            すべてのスペースで使えます
          </p>
        </div>
      ) : (
        <div class="favorites">
          {state.favoriteIds.map((id, i) => {
            const app = state.apps[id]
            const last = i === state.favoriteIds.length - 1
            const line = drag?.favorite === i ? 'line-before' : last && drag?.favorite === i + 1 ? 'line-after' : ''
            return (
              <div
                key={id}
                data-app={id}
                data-site={siteOf(app.url)}
                data-glide={id}
                class={`tile ${onClass(id)} ${runtime.hovered === id ? 'linked' : ''} ${lifted(id)} ${line}`}
                title={`${app.name}（お気に入り・全スペース共通）`}
                {...act(id)}
                {...hold({ key: id, from: 'tile' })}
                {...point(id)}
              >
                <HomeFavicon id={id} src={info(id)?.favicon ?? app.favicon} label={app.name} away={!!info(id)?.away} size={20} />
                {info(id)?.away && <span class="away-dot" />}
                <Unread n={info(id)?.unread ?? 0} settings={state.settings} />
              </div>
            )
          })}
        </div>
      )}

      <div key={space.id} class={`scroll ${slide.current}`}>
        <div
          class="space-name"
          onContextMenu={(e) => {
            e.preventDefault()
            send({ type: 'contextMenu', target: 'space', id: space.id })
          }}
        >
          <button
            class="space-title"
            title="アイコンと名前を変える"
            onClick={() => send({ type: 'openOverlay', mode: { kind: 'editSpace', spaceId: space.id } })}
          >
            <span class="space-icon">{space.icon}</span>
            <span class="label">{space.name}</span>
          </button>
          <button class="icon small" title="新しいフォルダ" onClick={() => send({ type: 'addFolder' })}>
            <Icon name="folderAdd" size={17} />
          </button>
          <button
            class="icon small"
            title="アプリを追加 (⌘N)"
            onClick={() => send({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } })}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        {space.layout.map((x) => (isFolder(x) ? folderRows(x) : row(x, 'apps')))}
        {space.layout.length === 0 && (
          <button class="row hint" onClick={() => send({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } })}>
            <Icon name="plus" size={14} />
            <span class="label">アプリを追加（⌘N）</span>
          </button>
        )}

        <div class="divider" />

        {space.tabLayout.map((x) => row(x, 'tabs'))}
        {drag?.line && <i class={`slot-line ${drag.line.inside ? 'inside' : ''}`} style={{ top: `${drag.line.top}px` }} />}
      </div>

      <UpdateNote />
      <SpaceBar state={state} pin={floating} />
      {!floating && <Resizer width={width} />}
    </div>
  )
}

/**
 * Around the pages of a Split View, which are views of their own drawn above this page: a bar on top of each, the ring
 * round the one you are in, the dividers, an empty pane, and the gap that opens where something is being dragged to.
 */
function Panes({ snap }: { snap: Snapshot }) {
  const { state, runtime } = snap
  const latest = useRef(snap)
  latest.current = snap
  const box = useRef<HTMLDivElement>(null)
  const own = currentPanes(state)
  const panes = runtime.preview?.panes ?? own
  if (panes.length < 2) return null
  const current = currentView(state)
  const gaps = PANE_GAP * (panes.length - 1)
  let before = 0
  const spots = panes.map((p, i) => {
    const left = `calc((100% - ${gaps}px) * ${before} + ${PANE_GAP * i}px)`
    before += p.w
    return { ...p, left, width: `calc((100% - ${gaps}px) * ${p.w})` }
  })
  return (
    <div class="panes" ref={box} style={{ marginRight: `${runtime.panelSpace}px` }}>
      {spots.map((p) => {
        const id = p.view
        const v = runtime.views[id]
        const focus = id === current
        const style = { left: p.left, width: p.width }
        if (!own.some((q) => q.view === id))
          return (
            <div key={id} class="pane gap" style={style}>
              <Face snap={snap} id={id} size={24} />
            </div>
          )
        if (isBlank(id)) return <div key={id} class="pane blank focus" style={style} />
        return (
          <div
            key={id}
            class={`pane ${focus ? 'focus' : ''} ${runtime.hovered === id ? 'linked' : ''} ${runtime.preview?.view === id ? 'lifted' : ''}`}
            style={style}
            onPointerEnter={() => send({ type: 'hover', view: id })}
            onPointerLeave={() => send({ type: 'hover' })}
          >
            <div
              class="pane-bar"
              onClick={() => !focus && send({ type: 'selectView', viewId: id })}
              onPointerDown={(e) => startDrag(e, { key: id, from: 'view' }, () => latest.current)}
            >
              <div class="pane-start">
                {focus && (
                  <>
                    <button class="icon" title="戻る (⌘[)" disabled={!v?.canGoBack} onClick={() => send({ type: 'back' })}>
                      <Icon name="back" />
                    </button>
                    <button class="icon" title="進む (⌘])" disabled={!v?.canGoForward} onClick={() => send({ type: 'forward' })}>
                      <Icon name="forward" />
                    </button>
                  </>
                )}
              </div>
              <span class="pane-host">{faceOf(snap, id).own ? '設定' : hostOf(v?.url ?? state.apps[id]?.url ?? state.tabs[id]?.url)}</span>
              <div class="pane-end">
                {focus && own.length < MAX_PANES && (
                  <button class="icon pane-add" title="横に画面を足す (⌘⇧=)" onClick={() => send({ type: 'addPane', after: id })}>
                    <Icon name="addPane" />
                  </button>
                )}
                <button
                  class="icon"
                  aria-label="閉じる"
                  onClick={(e) => {
                    e.stopPropagation()
                    send({ type: 'closePane', view: id })
                  }}
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>
          </div>
        )
      })}
      {!runtime.preview && spots.slice(1).map((p, i) => <Grip key={i} at={i} left={p.left} box={box} state={state} />)}
    </div>
  )
}

/** The divider between two panes: drag to change their widths, double-click to make every pane the same. */
function Grip({ at, left, box, state }: { at: number; left: string; box: { current: HTMLDivElement | null }; state: State }) {
  const [active, setActive] = useState(false)
  const stop = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => stop.current?.(), [])
  const group = groupOf(activeSpace(state), currentView(state))
  /** Followed on the window, not on the divider: it moves with the pages, and must not lose the pointer on the way. */
  const hold = (e: PointerEvent, g: SplitGroup) => {
    stop.current?.()
    const widths = g.panes.map((p) => p.w)
    const room = Math.max(1, (box.current?.clientWidth ?? 1) - PANE_GAP * (widths.length - 1))
    let next: number[] | undefined
    let frame: number | undefined
    const flush = () => {
      frame = undefined
      if (next) send({ type: 'resizePanes', group: g.id, widths: next })
      next = undefined
    }
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId || !m.buttons) return
      next = dragDivider(widths, at, (m.clientX - e.clientX) / room)
      // One update per frame: each one resizes the pages too.
      frame ??= requestAnimationFrame(flush)
    }
    const end = (m?: PointerEvent) => {
      if (m && m.pointerId !== e.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      stop.current = undefined
      if (frame !== undefined) cancelAnimationFrame(frame)
      flush()
      setActive(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    stop.current = () => end()
    setActive(true)
  }
  if (!group) return null
  return (
    <div
      class={`grip ${active ? 'on' : ''}`}
      style={{ left: `calc(${left} - ${PANE_GAP}px)` }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        hold(e, group)
      }}
      onDblClick={() => send({ type: 'resizePanes', group: group.id, widths: group.panes.map(() => 1) })}
    />
  )
}

/** The sidebar's right edge: drag to change its width, double-click to put it back. */
function Resizer({ width }: { width: number }) {
  const drag = useRef<{ pointer: number; x: number; w: number; frame?: number; next?: number } | undefined>(undefined)
  const [active, setActive] = useState(false)
  const apply = (w: number) => send({ type: 'settings', patch: { sidebarWidth: w } })
  const end = (el?: HTMLElement) => {
    const d = drag.current
    if (!d) return
    drag.current = undefined
    setActive(false)
    if (d.frame !== undefined) cancelAnimationFrame(d.frame)
    if (el?.hasPointerCapture(d.pointer)) el.releasePointerCapture(d.pointer)
    if (d.next !== undefined) apply(d.next)
  }
  useEffect(() => () => end(), [])
  return (
    <div
      class={`resizer ${active ? 'on' : ''}`}
      title="ドラッグで幅を変える（ダブルクリックで元に戻す）"
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return
        e.preventDefault()
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        drag.current = { pointer: e.pointerId, x: e.clientX, w: width }
        setActive(true)
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || e.pointerId !== d.pointer) return
        d.next = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(d.w + e.clientX - d.x)))
        // One update per frame: each one moves the page views too.
        if (d.frame === undefined) {
          d.frame = requestAnimationFrame(() => {
            const cur = drag.current
            if (!cur) return
            cur.frame = undefined
            if (cur.next !== undefined) apply(cur.next)
          })
        }
      }}
      onPointerUp={(e) => e.pointerId === drag.current?.pointer && end(e.currentTarget as HTMLElement)}
      onPointerCancel={(e) => e.pointerId === drag.current?.pointer && end(e.currentTarget as HTMLElement)}
      onLostPointerCapture={(e) => e.pointerId === drag.current?.pointer && end(e.currentTarget as HTMLElement)}
      onDblClick={() => apply(240)}
    />
  )
}

/** A downloaded update waits for a restart: a small note above the spaces. */
function UpdateNote() {
  const snap = useOrbit()
  const u = snap?.runtime.update
  if (u?.status !== 'ready') return null
  return (
    <button class="update-note" title="再起動して新しいバージョンにする" onClick={() => send({ type: 'restartToUpdate' })}>
      再起動してアップデート（{u.version}）
    </button>
  )
}

function SpaceBar({ state, pin = false }: { state: State; pin?: boolean }) {
  return (
    <div class="spacebar">
      {state.spaces.map((s, i) => (
        <button
          key={s.id}
          class={`space ${s.id === state.activeSpaceId ? 'on' : ''}`}
          title={`${s.name}（⌘${i + 1}）`}
          onClick={() => send({ type: 'selectSpace', spaceId: s.id })}
          onContextMenu={(e) => {
            e.preventDefault()
            send({ type: 'contextMenu', target: 'space', id: s.id })
          }}
        >
          <span class="space-glyph">{s.icon}</span>
        </button>
      ))}
      <button class="space add" title="スペースを追加 (⌘G)" onClick={() => send({ type: 'openOverlay', mode: { kind: 'addSpace' } })}>
        <Icon name="plus" size={15} />
      </button>
      {pin && <SidebarToggle pin />}
    </div>
  )
}

/** The window is tinted with the space colour, like Arc; a dark colour gets light text. */
export function applySpaceColor(color: string, paintBody = true): void {
  const b = document.body
  b.style.setProperty('--space', color)
  b.classList.toggle('dark', !isLightColor(color))
  if (paintBody) b.style.background = color
}

/**
 * The hidden sidebar, slid in over the page. It slides away when the pointer leaves it; only ⌘S
 * (or the pin button) brings the sidebar back for good.
 */
function FloatRoot() {
  const snap = useOrbit()
  const [phase, setPhase] = useState<'in' | 'out'>('in')
  const [round, setRound] = useState(0)
  const shown = snap?.runtime.floating ?? false
  // Each time the main process shows this view again, slide in again.
  useEffect(() => {
    if (!shown) return
    setPhase('in')
    setRound((r) => r + 1)
  }, [shown])
  // The main process also notices a pointer that left without passing over the sidebar.
  useEffect(() => {
    const leave = () => setPhase('out')
    window.addEventListener('orbit-float-leave', leave)
    return () => window.removeEventListener('orbit-float-leave', leave)
  }, [])
  if (!snap) return null
  applySpaceColor(activeSpace(snap.state).color, false)
  return (
    <>
      <div
        key={round}
        class={`float-wrap ${phase}`}
        onMouseEnter={() => setPhase('in')}
        onMouseLeave={() => !isHeld() && setPhase('out')}
        onAnimationEnd={(e) => {
          if (phase === 'out' && e.target === e.currentTarget) send({ type: 'floatSidebar', show: false })
        }}
      >
        <Sidebar snap={snap} floating />
      </div>
      <Ghost snap={snap} />
    </>
  )
}

const MAX_SATELLITES = 12

/** Where an app lives, shown on its satellite: its space (emoji and name), or the favorites shared by all. */
function homeOf(state: State, appId: string): { icon: string; name: string } | undefined {
  if (state.favoriteIds.includes(appId)) return { icon: '⭐', name: 'お気に入り' }
  // An app pinned in more than one space shows the current one if it is there.
  const here = activeSpace(state)
  const space = here.appIds.includes(appId) ? here : state.spaces.find((s) => s.appIds.includes(appId))
  return space ? { icon: space.icon, name: space.name } : undefined
}

/** The apps that go round the planet: yours from every space and the favorites, so you see everything at a glance. */
function satellitesOf(snap: Snapshot, now: number): Satellite[] {
  const { state, runtime } = snap
  const ids = [...new Set([...state.favoriteIds, ...state.spaces.flatMap((s) => s.appIds)])].filter((id) => state.apps[id])
  // Your apps, the ones you open most first. Up to 12 fit round the planet without crowding; the rest are a ⌘T away.
  const mine: Satellite[] = byUse(state, ids, now)
    .slice(0, MAX_SATELLITES)
    .map((id) => ({
      id,
      name: state.apps[id].name,
      favicon: runtime.views[id]?.favicon ?? state.apps[id].favicon,
      unread: runtime.views[id]?.unread ?? 0,
      space: homeOf(state, id),
    }))
  // While you have only a few, apps people open all day fill the sky as recommendations.
  const extra = recommendationsFor(state, RECOMMEND_UNTIL - mine.length).map((r) => ({
    id: `rec-${r.id}`,
    name: r.name,
    favicon: r.favicon,
    unread: 0,
    suggest: r.url,
  }))
  return [...mine, ...extra]
}

/** Recommendations fill the Orbit screen up to this many satellites. */
const RECOMMEND_UNTIL = 8

function Root() {
  const snap = useOrbit()
  const [flyer, setFlyer] = useState<Launch>()
  // Bumped to reset the Orbit screen if a launch does not go through.
  const [stageKey, setStageKey] = useState(0)
  const homeRef = useRef(true)
  const openedAt = useRef(Date.now())
  const [assembling, setAssembling] = useState(false)
  const wasHome = useRef<boolean | undefined>(undefined)
  const home = snap?.runtime.home ?? true
  homeRef.current = home
  // Leaving the Orbit screen: the deck (top bar, sidebar) assembles in 3D for a moment.
  useEffect(() => {
    if (wasHome.current && !home) {
      setAssembling(true)
      const t = window.setTimeout(() => setAssembling(false), 1900)
      wasHome.current = home
      return () => clearTimeout(t)
    }
    wasHome.current = home
  }, [home])
  if (!snap) return null
  const space = activeSpace(snap.state)
  // The Orbit screen is night sky to the edges; the space colour comes in with the deck when you leave it.
  applySpaceColor(space.color, false)
  document.body.style.background = home ? STAGE_BG : space.color
  const { sidebarHidden } = snap.state.settings
  const sidebarWidth = sidebarWidthOf(snap)
  // The toolbar across the top (with the URL) is there only while the sidebar is hidden.
  const topBar = sidebarHidden
  // The order is worked out once a window opens (not on every update), so satellites do not swap places under you.
  const satellites = satellitesOf(snap, openedAt.current)
  // The Orbit screen fills the window at first; after launch it shrinks into the page area, under the page.
  // Only the start itself: a space with nothing to show is simply its pastel colour, with no planet.
  const showStage = home || snap.runtime.launching
  const more = satellites.length >= MAX_SATELLITES ? ' ほかのアプリは ⌘T で。' : '（⌘T で探す）'
  const suggesting = satellites.some((s) => s.suggest)
  const hint = satellites.length
    ? suggesting
      ? '衛星を選んで、出発。点線の衛星はおすすめ（選ぶと入れるスペースを聞きます）。'
      : `よく開くアプリほど内側の軌道に。選んで、出発。${more}`
    : 'まずはアプリを追加（⌘N）'
  const slot = {
    top: `${topBar ? 40 : 8}px`,
    left: `${sidebarHidden ? 8 : sidebarWidth}px`,
    right: '8px',
    bottom: '8px',
  }
  return (
    <div class={`window ${home ? 'at-home' : ''} ${assembling ? 'assembling' : ''}`}>
      {!home && topBar && <TopBar snap={snap} />}
      <div class="below">
        {!home &&
          (sidebarHidden ? (
            // Pointing at the left edge slides the sidebar in over the page; it does not pin it back.
            <div class="peek-edge" onMouseEnter={() => send({ type: 'floatSidebar', show: true })} />
          ) : (
            <Sidebar snap={snap} />
          ))}
        <div class={`stage-slot ${topBar ? '' : 'no-topbar'} ${sidebarHidden ? 'no-sidebar' : ''}`}>
          {!showStage && (currentPanes(snap.state).length > 1 || snap.runtime.preview ? <Panes snap={snap} /> : currentView(snap.state) && <div class="page-frame" />)}
        </div>
      </div>
      {showStage && (
        <div class={`stage-layer ${home ? 'full' : ''}`} style={home ? undefined : slot}>
          <Stage
            key={stageKey}
            satellites={satellites}
            launching={snap.runtime.launching}
            hint={hint}
            places={snap.state.spaces.map((sp) => ({ id: sp.id, icon: sp.icon, name: sp.name }))}
            onLaunch={(l) => {
              // No flight when there is no sidebar to land in, or when motion is turned down.
              const fly = !sidebarHidden && !matchMedia('(prefers-reduced-motion: reduce)').matches
              if (l.suggest) {
                // A recommendation: add it to this space, and land on its new row (found by its site).
                if (fly) setFlyer(l)
                // A recommendation goes where you picked in its menu, and you go there with it.
                const place = l.place ?? { spaceId: snap.state.activeSpaceId }
                const spaceId = 'spaceId' in place ? place.spaceId : snap.state.activeSpaceId
                send({ type: 'addApp', name: l.name, url: l.suggest, spaceId, favorite: 'favorite' in place, open: true })
              } else {
                if (fly) setFlyer(l)
                send({ type: 'selectView', viewId: l.id })
              }
              // If the app could not be opened, put the Orbit screen back as it was.
              window.setTimeout(() => {
                if (!homeRef.current) return
                setFlyer(undefined)
                setStageKey((k) => k + 1)
              }, 1500)
            }}
          />
        </div>
      )}
      <Ghost snap={snap} />
      {flyer && <Flyer key={flyer.id} launch={flyer} onDone={() => setFlyer(undefined)} />}
    </div>
  )
}

if (FLOAT) document.body.classList.add('float')
render(FLOAT ? <FloatRoot /> : <Root />, document.getElementById('root')!)
