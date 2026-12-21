// The sidebar, laid out like Arc: controls, URL, favorites, the space's pinned apps, temp tabs, space switcher.
// With ?float=1 this page is the hidden sidebar sliding in over the page instead.
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Command } from '../../shared/ipc'
import type { AppDef, Settings, State, ViewInfo } from '../../shared/types'
import { activeSpace, byUse, currentView, internalPage, isLightColor, SIDEBAR_MAX, SIDEBAR_MIN, sidebarWidthFor, STAGE_BG } from '../../shared/model'
import { recommendationsFor, siteOf } from '../../shared/recommend'
import { newSwipe, swipeStep, type Swipe } from '../../shared/logic'
import { Flyer, Stage, type Launch, type Satellite } from './Stage'
import { Favicon, Icon, LockIcon } from './Icon'
import { PinnedExtensions } from './Extensions'
import { hostOf, orbit, useOrbit, type Snapshot } from './store'
import './styles.css'

type ListName = 'favorites' | 'pinned' | 'tabs'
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

/** Drag and drop inside and between the lists. */
function useDrag() {
  const [over, setOver] = useState<string>()
  const props = (list: ListName, id: string | null, index: number) => ({
    draggable: id !== null,
    onDragStart: (e: DragEvent) => id && e.dataTransfer?.setData('text/orbit', JSON.stringify({ list, id })),
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      setOver(`${list}:${index}`)
    },
    onDragLeave: () => setOver(undefined),
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setOver(undefined)
      const raw = e.dataTransfer?.getData('text/orbit')
      if (!raw) return
      const from = JSON.parse(raw) as { list: ListName; id: string }
      // Tabs only move among tabs; apps move between favorites and pinned.
      if ((from.list === 'tabs') !== (list === 'tabs')) return
      send({ type: 'move', list, id: from.id, index })
    },
    'data-over': over === `${list}:${index}` ? '' : undefined,
  })
  return props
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

function SplitButton({ on }: { on: boolean }) {
  return (
    <button class={`icon split-button ${on ? 'active' : ''}`} title="Split View (⌘⇧=)" onClick={() => send({ type: 'toggleSplit' })}>
      <Icon name="split" />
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
        <SplitButton on={!!state.splitView[state.activeSpaceId]} />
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
  const drag = useDrag()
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
  const split = state.splitView[space.id]
  // The URL field and back/forward follow the focused pane in Split View.
  const focused = runtime.focusedViewId ?? current
  const info = (id: string): ViewInfo | undefined => runtime.views[id]
  // On the Orbit screen nothing is open yet, so nothing is lit.
  const onClass = (id: string) => (runtime.home ? '' : current === id ? 'on' : split === id ? 'on split' : '')
  const pinned = space.appIds.filter((id) => !state.favoriteIds.includes(id))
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

  const appRow = (app: AppDef, index: number) => (
    <div
      key={app.id}
      data-app={app.id}
      data-site={siteOf(app.url)}
      class={`row ${onClass(app.id)}`}
      title={app.name}
      onClick={() => send({ type: 'selectView', viewId: app.id })}
      onContextMenu={(e) => {
        e.preventDefault()
        send({ type: 'contextMenu', target: 'app', id: app.id })
      }}
      {...drag('pinned', app.id, index)}
    >
      <HomeFavicon id={app.id} src={info(app.id)?.favicon ?? app.favicon} label={app.name} away={!!info(app.id)?.away} />
      <span class="label">
        {info(app.id)?.away && <span class="away-slash">/ </span>}
        {app.name}
      </span>
      <Unread n={info(app.id)?.unread ?? 0} settings={state.settings} />
    </div>
  )

  return (
    <div class={`sidebar ${isMac && !floating ? 'mac' : ''} ${floating ? 'floating' : ''}`} style={{ width: `${width}px` }} onWheel={onWheel}>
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
        <div class="pin-box" {...drag('favorites', null, 0)}>
          <Icon name="star" size={18} />
          <strong>Pin to Favorites</strong>
          <p>
            ドラッグしたアプリは
            <br />
            すべてのスペースで使えます
          </p>
        </div>
      ) : (
        <div class="favorites" {...drag('favorites', null, state.favoriteIds.length)}>
          {state.favoriteIds.map((id, i) => {
            const app = state.apps[id]
            return (
              <div
                key={id}
                data-app={id}
                data-site={siteOf(app.url)}
                class={`tile ${onClass(id)}`}
                title={`${app.name}（お気に入り・全スペース共通）`}
                onClick={() => send({ type: 'selectView', viewId: id })}
                onContextMenu={(e) => {
                  e.preventDefault()
                  send({ type: 'contextMenu', target: 'app', id })
                }}
                {...drag('favorites', id, i)}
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
          {...drag('pinned', null, pinned.length)}
        >
          <button
            class="space-title"
            title="アイコンと名前を変える"
            onClick={() => send({ type: 'openOverlay', mode: { kind: 'editSpace', spaceId: space.id } })}
          >
            <span class="space-icon">{space.icon}</span>
            <span class="label">{space.name}</span>
          </button>
          <button
            class="icon small"
            title="アプリを追加 (⌘N)"
            onClick={() => send({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } })}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        {pinned.map((id, i) => appRow(state.apps[id], i))}
        {pinned.length === 0 && (
          <button class="row hint" onClick={() => send({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } })}>
            <Icon name="plus" size={14} />
            <span class="label">アプリを追加（⌘N）</span>
          </button>
        )}

        <div class="divider" {...drag('tabs', null, space.tabIds.length)} />

        {space.tabIds.map((id, i) => {
          const tab = state.tabs[id]
          const v = info(id)
          const from = state.apps[tab.appId]?.name
          const own = !!internalPage(tab.url)
          return (
            <div
              key={id}
              class={`row tab ${onClass(id)}`}
              title={own ? 'Orbit の設定' : `${v?.title || tab.title || tab.url}\n${from} のログイン`}
              onClick={() => send({ type: 'selectView', viewId: id })}
              onAuxClick={(e) => e.button === 1 && send({ type: 'closeTab', tabId: id })}
              onContextMenu={(e) => {
                e.preventDefault()
                send({ type: 'contextMenu', target: 'tab', id })
              }}
              {...drag('tabs', id, i)}
            >
              {own ? <Icon name="gear" /> : <Favicon src={v?.favicon ?? tab.favicon} label={v?.title || tab.title || hostOf(tab.url)} />}
              <span class="label">{own ? '設定' : v?.title || tab.title || hostOf(tab.url)}</span>
              <Unread n={v?.unread ?? 0} settings={state.settings} />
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
            </div>
          )
        })}
      </div>

      <UpdateNote />
      <SpaceBar state={state} pin={floating} />
      {!floating && <Resizer width={width} />}
    </div>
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
    <div
      key={round}
      class={`float-wrap ${phase}`}
      onMouseEnter={() => setPhase('in')}
      onMouseLeave={() => setPhase('out')}
      onAnimationEnd={(e) => {
        if (phase === 'out' && e.target === e.currentTarget) send({ type: 'floatSidebar', show: false })
      }}
    >
      <Sidebar snap={snap} floating />
    </div>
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
          {!showStage && !home && currentView(snap.state) && <div class="page-frame" />}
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
      {flyer && <Flyer key={flyer.id} launch={flyer} onDone={() => setFlyer(undefined)} />}
    </div>
  )
}

if (FLOAT) document.body.classList.add('float')
render(FLOAT ? <FloatRoot /> : <Root />, document.getElementById('root')!)
