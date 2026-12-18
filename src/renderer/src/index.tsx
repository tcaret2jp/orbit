// The sidebar, laid out like Arc: controls, URL, favorites, the space's pinned apps, temp tabs, space switcher.
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Command } from '../../shared/ipc'
import type { AppDef, Settings, State, ViewInfo } from '../../shared/types'
import { activeSpace, byUse, currentView, SIDEBAR_MAX, SIDEBAR_MIN } from '../../shared/model'
import { recommendationsFor, siteOf } from '../../shared/recommend'
import { Flyer, Stage, starField, type Launch, type Satellite } from './Stage'
import { Favicon, Icon } from './Icon'
import { hostOf, orbit, useOrbit, type Snapshot } from './store'
import './styles.css'

type ListName = 'favorites' | 'pinned' | 'tabs'
const send = (cmd: Command) => orbit().send(cmd)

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

function SidebarToggle() {
  return (
    <button class="icon" title="サイドバーを隠す・出す (⌘S)" onClick={() => send({ type: 'toggleSidebar' })}>
      <Icon name="sidebar" />
    </button>
  )
}

function SplitButton({ on }: { on: boolean }) {
  return (
    <button class={`icon ${on ? 'active' : ''}`} title="Split View (⌘⇧=)" onClick={() => send({ type: 'toggleSplit' })}>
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
      <button class="icon" title="再読み込み (⌘R)" onClick={() => send({ type: 'reload' })}>
        <Icon name="reload" />
      </button>
    </>
  )
}

function UrlButton({ snap }: { snap: Snapshot }) {
  const { state, runtime } = snap
  const focused = focusedOf(snap)
  const cur = focused ? runtime.views[focused] : undefined
  const url = urlOf(snap)
  return (
    <button class="url" title="URL を変える (⌘L)" onClick={() => send({ type: 'openOverlay', mode: { kind: 'command', editUrl: true } })}>
      {cur?.loading ? <span class="spinner" /> : <span class={`signal ${url ? 'live' : ''}`} aria-hidden="true" />}
      <span class="label">{hostOf(url) || 'アプリを選ぶ'}</span>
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
      <span class="emoji">{copied ? '✓' : '🔗'}</span>
      {copied && <span class="copied-tip">コピーしました</span>}
    </button>
  )
}

function Extensions({ snap }: { snap: Snapshot }) {
  const { runtime } = snap
  if (!runtime.activePartition || runtime.activeWebContentsId === undefined) return null
  return (
    <browser-action-list
      key={`${runtime.activePartition}:${runtime.extensionsVersion}`}
      class="extensions"
      partition={runtime.activePartition}
      tab={String(runtime.activeWebContentsId)}
      alignment="bottom right"
    />
  )
}

/** Arc's toolbar across the window: controls over the sidebar, the URL over the page, Split View at the right. */
function TopBar({ snap }: { snap: Snapshot }) {
  const { state, runtime } = snap
  const focused = focusedOf(snap)
  const cur = focused ? runtime.views[focused] : undefined
  const isMac = runtime.platform === 'darwin'
  const left = state.settings.sidebarHidden ? undefined : `${state.settings.sidebarWidth}px`
  return (
    <div class={`windowbar ${isMac ? 'mac' : ''}`}>
      <div class="windowbar-left" style={{ width: left }}>
        <SidebarToggle />
        <span class="grow" />
        <NavButtons cur={cur} />
      </div>
      <div class="windowbar-center">
        <CopyUrl snap={snap} />
        <UrlButton snap={snap} />
        <Extensions snap={snap} />
      </div>
      <div class="windowbar-right">
        <SplitButton on={!!state.splitView[state.activeSpaceId]} />
      </div>
    </div>
  )
}

function Sidebar({ snap }: { snap: Snapshot }) {
  const drag = useDrag()
  const wheel = useRef({ x: 0, t: 0 })
  const { state, runtime } = snap
  const space = activeSpace(state)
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

  // Two-finger swipe across the sidebar changes space, like Arc.
  const onWheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const w = wheel.current
    const now = Date.now()
    if (now - w.t > 400) w.x = 0
    w.t = now
    w.x += e.deltaX
    if (Math.abs(w.x) > 120) {
      send({ type: 'shiftSpace', delta: w.x > 0 ? 1 : -1 })
      w.x = 0
      w.t = now + 600
    }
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
      <Favicon src={info(app.id)?.favicon ?? app.favicon} label={app.name} />
      <span class="label">{app.name}</span>
      <Unread n={info(app.id)?.unread ?? 0} settings={state.settings} />
    </div>
  )

  return (
    <div class={`sidebar ${isMac && !state.settings.topBar ? 'mac' : ''}`} style={{ width: `${state.settings.sidebarWidth}px` }} onWheel={onWheel}>
      {!state.settings.topBar && (
        <>
          <div class="topbar">
            <SidebarToggle />
            <span class="grow" />
            <SplitButton on={!!split} />
            <NavButtons cur={cur} />
          </div>
          <div class="urlbar">
            <UrlButton snap={snap} />
            <Extensions snap={snap} />
          </div>
        </>
      )}

      {state.favoriteIds.length > 0 && (
        <div class="favorites" {...drag('favorites', null, state.favoriteIds.length)}>
          {state.favoriteIds.map((id, i) => {
            const app = state.apps[id]
            return (
              <div
                key={id}
                data-app={id}
                data-site={siteOf(app.url)}
                class={`tile ${onClass(id)}`}
                title={app.name}
                onClick={() => send({ type: 'selectView', viewId: id })}
                onContextMenu={(e) => {
                  e.preventDefault()
                  send({ type: 'contextMenu', target: 'app', id })
                }}
                {...drag('favorites', id, i)}
              >
                <Favicon src={info(id)?.favicon ?? app.favicon} label={app.name} size={18} />
                <Unread n={info(id)?.unread ?? 0} settings={state.settings} />
              </div>
            )
          })}
        </div>
      )}

      <div class="scroll">
        <div
          class="space-name"
          onContextMenu={(e) => {
            e.preventDefault()
            send({ type: 'contextMenu', target: 'space', id: space.id })
          }}
          {...drag('pinned', null, pinned.length)}
        >
          <button
            class="space-icon"
            title="アイコンと名前を変える"
            onClick={() => send({ type: 'openOverlay', mode: { kind: 'editSpace', spaceId: space.id } })}
          >
            {space.icon}
          </button>
          <span class="label">{space.name}</span>
          <button
            class="icon small"
            title="アプリを追加 (⌘N)"
            onClick={() => send({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } })}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>
        {pinned.map((id, i) => appRow(state.apps[id], i))}
        {pinned.length === 0 && state.favoriteIds.length === 0 && (
          <button class="row hint" onClick={() => send({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } })}>
            <Icon name="plus" size={14} />
            <span class="label">アプリを追加（⌘N）</span>
          </button>
        )}

        <div class="divider" {...drag('tabs', null, space.tabIds.length)}>
          <span class="divider-sat" aria-hidden="true" />
        </div>

        {space.tabIds.map((id, i) => {
          const tab = state.tabs[id]
          const v = info(id)
          const from = state.apps[tab.appId]?.name
          return (
            <div
              key={id}
              class={`row tab ${onClass(id)}`}
              title={`${v?.title || tab.title || tab.url}\n${from} のログイン`}
              onClick={() => send({ type: 'selectView', viewId: id })}
              onAuxClick={(e) => e.button === 1 && send({ type: 'closeTab', tabId: id })}
              onContextMenu={(e) => {
                e.preventDefault()
                send({ type: 'contextMenu', target: 'tab', id })
              }}
              {...drag('tabs', id, i)}
            >
              <Favicon src={v?.favicon ?? tab.favicon} label={v?.title || tab.title || hostOf(tab.url)} />
              <span class="label">{v?.title || tab.title || hostOf(tab.url)}</span>
              <Unread n={v?.unread ?? 0} settings={state.settings} />
              <button
                class="icon close"
                title="閉じる (⌘W)"
                onClick={(e) => {
                  e.stopPropagation()
                  send({ type: 'closeTab', tabId: id })
                }}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          )
        })}
      </div>

      <SpaceBar state={state} />
      <Resizer width={state.settings.sidebarWidth} />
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

function SpaceBar({ state }: { state: State }) {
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
          {s.id === state.activeSpaceId && <span class="space-orbit" aria-hidden="true" />}
        </button>
      ))}
      <button class="space add" title="スペースを追加 (⌘G)" onClick={() => send({ type: 'openOverlay', mode: { kind: 'addSpace' } })}>
        <Icon name="plus" size={15} />
      </button>
    </div>
  )
}

/** The theme lives on <body>: a class for the look and the space colour as --space for the glow. */
export function applyTheme(theme: 'cosmos' | 'arc', spaceColor: string): void {
  const b = document.body
  b.classList.toggle('cosmos', theme === 'cosmos')
  b.classList.toggle('arc', theme === 'arc')
  b.style.setProperty('--space', spaceColor)
  b.style.background = theme === 'arc' ? spaceColor : ''
}

const SKY_FAR = starField(260, 0, 3)
const SKY_NEAR = starField(70, 0.5, 59)

/** Stars behind the whole window: the sidebar and top bar float over them, the pages sit in front. */
function Sky() {
  return (
    <div class="sky" aria-hidden="true">
      <div class="sky-nebula" />
      <div class="sky-stars far" style={{ boxShadow: SKY_FAR }} />
      <div class="sky-stars near" style={{ boxShadow: SKY_NEAR }} />
    </div>
  )
}

const MAX_SATELLITES = 12

/** The apps that go round the planet: favorites, then the ones pinned in this space. */
function satellitesOf(snap: Snapshot, now: number): Satellite[] {
  const { state, runtime } = snap
  const ids = [...state.favoriteIds, ...activeSpace(state).appIds.filter((id) => !state.favoriteIds.includes(id))]
  // Your apps, the ones you open most first. Up to 12 fit round the planet without crowding; the rest are a ⌘O away.
  const mine: Satellite[] = byUse(state, ids.filter((id) => state.apps[id]), now)
    .slice(0, MAX_SATELLITES)
    .map((id) => ({ id, name: state.apps[id].name, favicon: runtime.views[id]?.favicon ?? state.apps[id].favicon, unread: runtime.views[id]?.unread ?? 0 }))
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
  applyTheme(snap.state.settings.theme, space.color)
  const cosmos = snap.state.settings.theme === 'cosmos'
  const { topBar, sidebarHidden, sidebarWidth } = snap.state.settings
  // The order is worked out once a window opens (not on every update), so satellites do not swap places under you.
  const satellites = satellitesOf(snap, openedAt.current)
  // The Orbit screen fills the window at first; after launch it shrinks into the page area, under the page.
  const showStage = home || snap.runtime.launching || !currentView(snap.state)
  const more = satellites.length >= MAX_SATELLITES ? ' ほかのアプリは ⌘O で。' : '（⌘O で探す）'
  const suggesting = satellites.some((s) => s.suggest)
  const hint = satellites.length
    ? suggesting
      ? '衛星を選んで、出発。点線の衛星はおすすめ（選ぶとこのスペースに追加）。'
      : `よく開くアプリほど内側の軌道に。選んで、出発。${more}`
    : Object.keys(snap.state.apps).length
      ? 'このスペースにはまだアプリがありません（⌘N で追加）'
      : 'まずはアプリを追加（⌘N）'
  const slot = {
    top: `${topBar ? 40 : 8}px`,
    left: `${sidebarHidden ? 8 : sidebarWidth}px`,
    right: '8px',
    bottom: '8px',
  }
  return (
    <div class={`window ${home ? 'at-home' : ''} ${assembling ? 'assembling' : ''}`}>
      {cosmos && <Sky />}
      {!home && topBar && <TopBar snap={snap} />}
      <div class="below">
        {!home &&
          (sidebarHidden ? (
            <div class="peek-edge" onMouseEnter={() => send({ type: 'toggleSidebar' })} title="サイドバーを出す" />
          ) : (
            <Sidebar snap={snap} />
          ))}
        <div class={`stage-slot ${topBar ? '' : 'no-topbar'} ${sidebarHidden ? 'no-sidebar' : ''}`}>
          {!showStage && !home && <div class="page-frame" />}
        </div>
      </div>
      {showStage && (
        <div class={`stage-layer ${home ? 'full' : ''}`} style={home ? undefined : slot}>
          <Stage
            key={stageKey}
            satellites={satellites}
            launching={snap.runtime.launching}
            hint={hint}
            onLaunch={(l) => {
              // No flight when there is no sidebar to land in, or when motion is turned down.
              const fly = !sidebarHidden && !matchMedia('(prefers-reduced-motion: reduce)').matches
              if (l.suggest) {
                // A recommendation: add it to this space, and land on its new row (found by its site).
                if (fly) setFlyer(l)
                send({ type: 'addApp', name: l.name, url: l.suggest, spaceId: snap.state.activeSpaceId, favorite: false })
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

render(<Root />, document.getElementById('root')!)
