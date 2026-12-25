// The main window: the sidebar UI, one WebContentsView per app or tab, and an overlay for dialogs.
import { BrowserWindow, Menu, WebContents, WebContentsView, app, clipboard, dialog, ipcMain, screen, session, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { CH, type Command, type InitPayload } from '../shared/ipc'
import type { Device, OpenTarget, OverlayMode, Pane, Rect, RuntimeState, SiteInfo, State, Suggestion, ViewInfo, Space } from '../shared/types'
import * as M from '../shared/model'
import * as Split from '../shared/split'
import { foldersOf, groupOf, groupsOf, isBlank, neighbour, PANE_BAR, paneSpans } from '../shared/layout'
import { commandFor } from '../shared/actions'
import { decideOpen, isAwayFromHome, shouldGoHome, suggest, suggestForPane, unreadFromTitle } from '../shared/logic'
import { extensionOf } from '../shared/extensions'
import { opensOwnPage } from './extension-api'
import { HistoryFile, StateFile } from './files'
import { canGrant, grantFor, grantedFor, preparePartition, revokeFor } from './permissions'
import { noteLaunch } from './launchlog'
import { browserTargets, isDefaultBrowser, isHtmlFile, makeDefaultBrowser, openBrowserSettings, openInBrowser } from './browsers'

const PAD = 8
/** The corners of the page views (setBorderRadius). The sliding sidebar draws the same corners. */
const PAGE_RADIUS = 9
const PEEK_BAR = 36
/** Height of the toolbar across the top of the window. It shows only while the sidebar is hidden. */
export const TOP_BAR = 40

/** Electron writes to the clipboard asynchronously, so a failure arrives later. */
function copyText(text: string): void {
  clipboard.writeText(text).catch((e: unknown) => console.error('Orbit: could not copy', e))
}

/** How long the launch animation plays before the page shows, and how long the page takes to grow in. */
const LAUNCH_MS = 1150
const INTRO_MS = 420

/** A pane part way through growing from the middle of the page area to its place. */
function growing(rect: Rect, area: Rect, t: number): Rect {
  const e = 1 - Math.pow(1 - t, 3)
  const s = 0.82 + 0.18 * e
  const cx = area.x + area.width / 2
  const cy = area.y + area.height / 2 + (1 - e) * 28
  return {
    x: Math.round(cx + (rect.x - cx) * s),
    y: Math.round(cy + (rect.y - area.y - area.height / 2) * s),
    width: Math.max(1, Math.round(rect.width * s)),
    height: Math.max(1, Math.round(rect.height * s)),
  }
}

/** Keeps the macOS window buttons centred in whichever bar holds them: the top bar, or the sidebar's own top row. */
function trafficLights(sidebarHidden: boolean): { x: number; y: number } {
  return sidebarHidden ? { x: 16, y: 13 } : { x: 16, y: 17 }
}

type UiPage = 'index' | 'overlay' | 'settings' | 'picker'

/** Auto Picture-in-Picture runs in its own JavaScript world: the page shares the DOM but cannot replace the
 *  functions used here, so the user gesture Orbit lends to start Picture-in-Picture is not the page's to use. */
const PIP_WORLD = 1001
/** Picture-in-Picture for the playing video (with sound). The request is remembered at once, so coming back before it
 *  finishes still closes it; closing it yourself forgets it, so a Picture-in-Picture you open later is left alone. */
const PIP_ENTER = `(() => {
  if (document.pictureInPictureElement || !document.pictureInPictureEnabled) return false
  const v = [...document.querySelectorAll('video')].find((v) => !v.paused && !v.ended && !v.muted && v.readyState > 2 && !v.disablePictureInPicture)
  if (!v) return false
  const own = { v, back: false }
  window.orbitPip = own
  v.addEventListener('leavepictureinpicture', () => { if (window.orbitPip === own) delete window.orbitPip }, { once: true })
  v.requestPictureInPicture()
    .then(() => { if (own.back) document.exitPictureInPicture().catch(() => {}) })
    .catch(() => { if (window.orbitPip === own) delete window.orbitPip })
  return true
})()`
const PIP_EXIT = `(() => {
  const own = window.orbitPip
  if (!own) return
  delete window.orbitPip
  own.back = true
  if (document.pictureInPictureElement === own.v) document.exitPictureInPicture().catch(() => {})
})()`

/** Background apps start one after another, this long apart at the least (and after the page on screen). */
const WARM_GAP_MS = 600
/** …but never wait longer than this for one app to finish loading before starting the next. */
const WARM_WAIT_MS = 5000
/** A tab (or a muted app) not looked at for this long is put to sleep: its page is closed until you come back. */
const SLEEP_AFTER_MS = 20 * 60 * 1000
/** …or this long while the Mac is short of memory (as Safari lets go of background tabs then). */
const SLEEP_AFTER_TIGHT_MS = 5 * 60 * 1000
const SLEEP_CHECK_MS = 60 * 1000

/** The "where to open?" window: 21:9, this wide (its height follows). */
const PICKER_WIDTH = 840

function rendererUrl(page: UiPage): { url?: string; file?: string } {
  // Only in development: a packaged Orbit never loads its UI from a dev server left in the environment.
  const dev = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  if (dev) return { url: `${dev}/${page}.html` }
  return { file: join(__dirname, `../renderer/${page}.html`) }
}

/** Load one of Orbit's own pages. `query` and `hash` pick a mode (the floating sidebar) or a section. */
function loadPage(wc: WebContents, page: UiPage, opts: { query?: Record<string, string>; hash?: string } = {}): void {
  const r = rendererUrl(page)
  if (r.url) {
    const u = new URL(r.url)
    for (const [k, v] of Object.entries(opts.query ?? {})) u.searchParams.set(k, v)
    if (opts.hash) u.hash = opts.hash
    void wc.loadURL(u.toString())
  } else {
    void wc.loadFile(r.file!, { query: opts.query, hash: opts.hash })
  }
}

export class Orbit {
  readonly win: BrowserWindow
  private readonly store = new StateFile()
  readonly history = new HistoryFile()
  private readonly views = new Map<string, WebContentsView>()
  private readonly info = new Map<string, ViewInfo>()
  /** Where each app's registered URL landed after redirects, and the apps on their way there. */
  private readonly homeLanding = new Map<string, string>()
  /** Value: you clicked or typed in the page since it started, so where it ends is your doing, not its home. */
  private readonly homeLoading = new Map<string, boolean>()
  /** Notifications that arrived while a view was not being looked at. */
  private readonly notified = new Map<string, number>()
  private overlayView: WebContentsView
  private overlay: OverlayMode = { kind: 'none' }
  /** The sidebar sliding in over the page while it is hidden and you point at the left edge. */
  /** Made only once the sidebar is hidden (most never hide it): one page fewer to run. */
  private floatView: WebContentsView | undefined
  private floating = false
  private floatTimer: NodeJS.Timeout | undefined
  /** Orbit's own pages open as tabs (the settings tab), by view id. */
  private readonly internal = new Set<string>()
  /** The view the pointer is over, in the sidebar or its pane (sent to the UI, which lights up the other side). */
  private hovered: string | undefined
  /** The folder being named in the sidebar. */
  private naming: string | undefined
  /** Something is being dragged in the sidebar, and the panes as they would be if it were dropped now. */
  private dragging = false
  private preview: { panes: Pane[]; view: string } | undefined
  private peek: { view: WebContentsView; appId: string } | undefined
  /** A new window starts at the Orbit screen; the first app you open leaves it. */
  private home = true
  /** The view last counted as opened (see setState). */
  private lastShown: string | undefined
  /** True while the launch animation plays, between leaving the Orbit screen and showing the page. */
  private launching = false
  private launchTimer: NodeJS.Timeout | undefined
  /** 0..1 while a page grows into place after launch; undefined when it is in place. */
  private intro: number | undefined
  private introTimer: NodeJS.Timeout | undefined
  private runtimeTimer: NodeJS.Timeout | undefined
  /** A state change only a page made (a tab's title or icon): sent to the UI a moment later, together. */
  private stateTimer: NodeJS.Timeout | undefined
  /** Background apps still waiting to start (see start). */
  private warmTimer: NodeJS.Timeout | undefined
  private sleepTimer: NodeJS.Timeout | undefined
  /** When each view was last on screen, to put the ones long out of sight to sleep. */
  private readonly seenAt = new Map<string, number>()
  /** Updates for UI pages out of sight (the overlay, the floating sidebar), sent when they show. */
  private readonly held = new Map<WebContents, Map<string, unknown>>()
  /** Called for every new page view, so features (notifications, extensions) can hook in. */
  readonly viewHooks: ((viewId: string, view: WebContentsView, partition: string) => void)[] = []
  readonly selectHooks: ((view: WebContentsView | undefined) => void)[] = []
  /** Called when the window goes away, so features can let go of timers and watchers. */
  readonly disposeHooks: (() => void)[] = []
  /** Called after every state change (the sync feature watches these). */
  readonly stateHooks: ((s: State) => void)[] = []
  /** Send a page to another of your computers (set by the sync feature). */
  sendToDevice: (deviceId: string, url: string, title?: string, appId?: string) => void = () => {}
  /** Your other computers, while logged in (set by the sync feature). */
  otherDevices: () => Device[] = () => []

  /** "Send to device ▸" for a page, when there is anywhere to send it. */
  private sendMenu(url: string | undefined, title: string | undefined, appId?: string): MenuItemConstructorOptions[] {
    const devices = this.otherDevices()
    if (!url || !M.isWebUrl(url) || devices.length === 0) return []
    return [{ label: 'ほかのデバイスに送る', submenu: devices.map((d) => ({ label: d.name, click: () => this.sendToDevice(d.id, url, title, appId) })) }]
  }
  /** Runtime info added by features (account, updates), merged into what the UI gets. */
  readonly runtimeExtras: (() => Partial<RuntimeState>)[] = []

  constructor(opts: { quiet?: boolean } = {}) {
    const isMac = process.platform === 'darwin'
    this.win = new BrowserWindow({
      width: 1280,
      height: 820,
      minWidth: 640,
      minHeight: 420,
      show: false,
      title: 'Orbit',
      // A new window opens on the Orbit screen: dark from the first frame.
      backgroundColor: M.windowColor(this.state, true),
      ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: trafficLights(this.state.settings.sidebarHidden) } : {}),
      webPreferences: { preload: join(__dirname, '../preload/sidebar.js'), sandbox: true, contextIsolation: true },
    })
    loadPage(this.win.webContents, 'index')
    // Started by a clicked link (Orbit as the default browser): only the "where to open?" window shows.
    // A link that came while the window was loading (macOS hands it over just after start) means Orbit was
    // started for it: the window stays hidden then too.
    this.win.once('ready-to-show', () => {
      const show = !opts.quiet && this.linksAsked === 0
      noteLaunch(`window ready to show (${show ? 'showing' : 'staying hidden'}, links ${this.linksAsked})`)
      if (show) this.win.show()
    })

    this.overlayView = new WebContentsView({
      webPreferences: { preload: join(__dirname, '../preload/sidebar.js'), sandbox: true, contextIsolation: true, transparent: true },
    })
    this.overlayView.setBackgroundColor('#00000000')
    loadPage(this.overlayView.webContents, 'overlay')
    this.overlayView.webContents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        e.preventDefault()
        this.closeOverlay()
      }
    })

    if (this.state.settings.sidebarHidden) this.makeFloatView()

    this.win.on('resize', () => {
      this.layout()
      this.scheduleRuntime()
    })
    this.win.on('focus', () => {
      for (const id of [...this.notified.keys()]) if (this.isVisible(id)) this.notified.delete(id)
      this.scheduleRuntime()
    })
    this.win.on('closed', () => this.dispose())
    this.registerIpc()
    // A new window does not bring back the temp tabs of the last one.
    this.store.set(M.withoutTabs(this.state))

  }

  /** Load the pages. Call after features have added their hooks. */
  start(): void {
    this.show()
    // Start every app in the background so logins stay warm and unread counts arrive: one after another,
    // so the window (and the app on screen) come up first and the Mac is never loading them all at once.
    this.warmTimer = setTimeout(() => this.warmNext(), WARM_GAP_MS)
    this.sleepTimer = setInterval(() => this.sleepIdle(), SLEEP_CHECK_MS)
  }

  /** Start the next background app that has no page yet; the one after it follows once this one has loaded. */
  private warmNext(): void {
    this.warmTimer = undefined
    if (this.disposed) return
    const id = Object.keys(this.state.apps).find((a) => !this.views.has(a) && !this.asleep.has(a))
    if (!id) return
    const view = this.ensureView(id)
    // Whichever comes first (loaded, or waited long enough) starts the next app, once.
    let done = false
    const wc = view?.webContents
    const next = () => {
      if (done) return
      done = true
      clearTimeout(this.warmWait)
      if (wc && !wc.isDestroyed()) wc.removeListener('did-stop-loading', next)
      if (this.warmTimer || this.disposed) return
      this.warmTimer = setTimeout(() => this.warmNext(), WARM_GAP_MS)
    }
    if (!wc) return next()
    this.warmWait = setTimeout(next, WARM_WAIT_MS)
    wc.once('did-stop-loading', next)
  }

  private warmWait: NodeJS.Timeout | undefined

  /** The Mac said it is short of memory at the last check (macOS memory pressure: warning or critical). */
  private memoryTight = false

  /** Ask macOS how it is for memory; the answer is used from the next check on. */
  private checkMemory(): void {
    if (process.platform !== 'darwin') return
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 2000 }, (err, out) => {
      // 1 normal, 2 warning, 4 critical. No answer counts as normal.
      this.memoryTight = !err && Number(out.trim()) >= 2
    })
  }

  /** Pages typed into since they last loaded: never put to sleep, what you typed would be lost. */
  private readonly typed = new Set<string>()

  /** Views put to sleep (their page closed); they wake when shown, and are not started in the background. */
  private readonly asleep = new Set<string>()

  /**
   * Like Safari, close tabs long out of sight (apps stay awake for their unread counts and notifications).
   * Their place in the sidebar stays, and they load again where they were when you open them.
   * Never one that is playing sound or on screen.
   */
  private sleepIdle(): void {
    if (this.disposed) return
    this.checkMemory()
    const now = Date.now()
    const after = this.memoryTight ? SLEEP_AFTER_TIGHT_MS : SLEEP_AFTER_MS
    for (const id of [...this.asleep]) if (!this.state.tabs[id]) this.asleep.delete(id)
    for (const [id, view] of [...this.views]) {
      if (this.isVisible(id) || this.internal.has(id)) {
        this.seenAt.set(id, now)
        continue
      }
      // Apps stay awake for their unread counts and notifications; only tabs sleep.
      if (!this.state.tabs[id]) continue
      const wc = view.webContents
      // Only what its address brings back: not a page you typed into (a form half filled), nor one that is no
      // web address (about:blank filled in by its opener, a data: page).
      const restorable = /^https?:/i.test(wc.getURL()) && !this.typed.has(id)
      if (wc.isDestroyed() || !restorable || wc.isCurrentlyAudible() || wc.isDevToolsOpened()) {
        this.seenAt.set(id, now)
        continue
      }
      const seen = this.seenAt.get(id)
      if (seen === undefined) {
        this.seenAt.set(id, now)
        continue
      }
      if (now - seen < after) continue
      this.seenAt.delete(id)
      this.asleep.add(id)
      this.destroyView(id)
    }
  }


  get state(): State {
    return this.store.get()
  }

  /** Save and send the new state. `reshow` puts the right views back in the window. */
  setState(next: State, reshow = true): void {
    // Every time a different app comes on screen (from the sidebar, ⌘O, a notification, a space switch…)
    // counts as opening it, which orders the Orbit screen. Temp tabs and the Orbit screen itself do not count.
    if (!this.home) {
      const shown = M.currentView(next)
      if (shown !== this.lastShown) {
        // Going from one pane to the next opens nothing.
        const beside = !!shown && groupOf(M.activeSpace(next), shown)?.panes.some((p) => p.view === this.lastShown)
        this.lastShown = shown
        if (shown && next.apps[shown] && !beside) next = M.noteOpen(next, shown, Date.now())
      }
    }
    const hiddenChanged = next.settings.sidebarHidden !== this.state.settings.sidebarHidden
    const colorChanged = M.windowColor(next, this.home) !== M.windowColor(this.state, this.home)
    // A tab that becomes an app keeps its page: where it is now is the app's home.
    for (const id of Object.keys(this.state.tabs)) {
      const wc = next.apps[id] && this.views.get(id)?.webContents
      if (!wc) continue
      if (wc.isLoading()) this.homeLoading.set(id, false)
      else this.homeLanding.set(id, wc.getURL())
    }
    this.store.set(next)
    for (const hook of this.stateHooks) hook(next)
    if (colorChanged) this.win.setBackgroundColor(M.windowColor(next, this.home))
    if (process.platform === 'darwin' && hiddenChanged) {
      this.win.setWindowButtonPosition(trafficLights(next.settings.sidebarHidden))
    }
    // Pinning the sidebar back puts the floating one away; hiding it gets the floating one ready.
    if (hiddenChanged && !next.settings.sidebarHidden) this.setFloating(false)
    if (hiddenChanged && next.settings.sidebarHidden) this.makeFloatView()
    clearTimeout(this.stateTimer)
    this.stateTimer = undefined
    this.broadcast(CH.state, next)
    if (reshow) this.show()
    // The command bar was choosing for an empty pane of the space you left.
    const pane = this.overlayPane()
    if (pane && !groupOf(M.activeSpace(this.state), pane)) this.closeOverlay()
  }

  /**
   * Save a change a page made on its own (a tab's title or icon), and send it to the UI a moment later,
   * together with any others: some pages change their title many times a second.
   */
  private setStateQuietly(next: State): void {
    this.store.set(next)
    for (const hook of this.stateHooks) hook(next)
    if (this.stateTimer) return
    this.stateTimer = setTimeout(() => {
      this.stateTimer = undefined
      if (!this.disposed) this.broadcast(CH.state, this.state)
    }, 150)
  }

  flush(): void {
    this.store.flush()
    this.history.flush()
  }

  /** Show a state that came from your other computers: pages of apps and tabs it no longer has close. */
  applySynced(next: State): void {
    if (this.disposed) return
    this.replaceState(next)
  }

  /** Show a state that may have lost apps and tabs: their pages close, and logins no app uses any more are forgotten. */
  private replaceState(next: State): void {
    const before = this.state
    this.setState(next)
    const there = (id: string) => !!this.state.apps[id] || !!this.state.tabs[id]
    for (const id of [...Object.keys(before.apps), ...Object.keys(before.tabs)]) if (!there(id)) this.destroyView(id)
    const logins = new Set(Object.keys(before.apps).filter((id) => !this.state.apps[id]).map((id) => M.loginOf(before, id)))
    for (const login of logins) if (!M.loginApp(this.state, login)) this.forgetApp(login)
  }

  /**
   * A page sent from another of your computers: a temp tab in the current space, with the login of the app it
   * came from if this computer has it, else the login a new tab would use. Not selected: a notification says so.
   */
  addSentTab(url: string, appIdHint?: string): string | undefined {
    if (this.disposed || !M.isWebUrl(url)) return undefined
    const appId = appIdHint && M.loginApp(this.state, appIdHint) ? appIdHint : this.loginForNewTab()
    if (!appId) return undefined
    const { state, id } = M.addTab(this.state, { appId, url, select: false })
    this.setState(state)
    return id
  }

  private disposed = false

  /** Close every page and stop listening, so nothing keeps running after the window is gone. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    // The "where to open?" window cannot work without this Orbit: it goes with it, and waiting links too.
    this.linkQueue = []
    this.pendingAt.clear()
    const picker = this.picker
    this.picker = undefined
    this.pickerUrl = undefined
    if (picker && !picker.isDestroyed()) picker.destroy()
    for (const hook of this.disposeHooks) hook()
    this.flush()
    clearTimeout(this.runtimeTimer)
    clearTimeout(this.stateTimer)
    clearTimeout(this.warmTimer)
    clearTimeout(this.warmWait)
    clearInterval(this.sleepTimer)
    this.held.clear()
    clearTimeout(this.launchTimer)
    clearInterval(this.introTimer)
    clearInterval(this.floatTimer)
    this.closePeek()
    for (const view of this.views.values()) if (!view.webContents.isDestroyed()) view.webContents.close()
    this.views.clear()
    if (!this.overlayView.webContents.isDestroyed()) this.overlayView.webContents.close()
    if (this.floatView && !this.floatView.webContents.isDestroyed()) this.floatView.webContents.close()
    for (const ch of [CH.init, CH.suggest, CH.extensions, CH.browsers]) ipcMain.removeHandler(ch)
    for (const ch of [CH.cmd, CH.peek, CH.notify]) ipcMain.removeAllListeners(ch)
  }

  // ---------- views ----------

  viewIdOf(wc: WebContents): string | undefined {
    for (const [id, view] of this.views) if (view.webContents === wc) return id
    return undefined
  }

  isVisible(viewId: string): boolean {
    if (this.home || this.launching) return false
    return Split.currentPanes(this.state).some((p) => p.view === viewId)
  }

  bumpUnread(viewId: string): void {
    this.notified.set(viewId, (this.notified.get(viewId) ?? 0) + 1)
    this.scheduleRuntime()
  }

  private unreadOf(viewId: string): number {
    return Math.max(this.info.get(viewId)?.unread ?? 0, this.notified.get(viewId) ?? 0)
  }

  private ensureView(viewId: string): WebContentsView | undefined {
    const existing = this.views.get(viewId)
    if (existing) return existing
    this.asleep.delete(viewId)
    this.seenAt.set(viewId, Date.now())
    const page = M.internalPage(this.state.tabs[viewId]?.url)
    if (page) return this.createInternalView(viewId, page)
    const appId = M.appIdOfView(this.state, viewId)
    if (!appId) return undefined
    const url = this.state.apps[viewId]?.url ?? this.state.tabs[viewId]?.url
    const view = this.createPageView(viewId, appId)
    if (this.state.apps[viewId]) this.homeLoading.set(viewId, false)
    if (url) this.loadFirst(view.webContents, url)
    return view
  }

  /** A new view's first page waits for the extensions to load: a page that came before them would not have them. */
  private loadFirst(wc: WebContents, url: string): void {
    this.waitingFor.set(wc, url)
    void this.beforeFirstLoad(wc.session).then(() => {
      const to = this.waitingFor.get(wc)
      this.waitingFor.delete(wc)
      if (this.disposed || wc.isDestroyed() || !to) return
      void wc.loadURL(to).catch(() => {})
    })
  }

  /** Views whose first page still waits, and where they go then. */
  private readonly waitingFor = new Map<WebContents, string>()

  /** Go to a URL. A view still waiting for its first page starts with this one instead. */
  go(wc: WebContents | undefined, url: string): void {
    if (!wc) return
    if (this.waitingFor.has(wc)) this.waitingFor.set(wc, url)
    else void wc.loadURL(url).catch(() => {})
  }

  /** Load an app's registered URL again; where it lands becomes its home. */
  private loadHome(appId: string): void {
    const app = this.state.apps[appId]
    if (!app) return
    // A view made just now is already loading its registered URL.
    if (!this.views.has(appId)) return void this.ensureView(appId)
    const view = this.views.get(appId)!
    this.homeLoading.set(appId, false)
    this.go(view.webContents, app.url)
  }

  /** Make a page view. `webContents` is passed when a page opened it (window.open), so the opener link is kept. */
  private createPageView(viewId: string, appId: string, webContents?: WebContents): WebContentsView {
    const partition = M.partitionOf(appId)
    this.preparePartition(appId)
    const view = webContents
      ? new WebContentsView({ webContents } as Electron.WebContentsViewConstructorOptions)
      : new WebContentsView({
          webPreferences: { partition, preload: join(__dirname, '../preload/web.js'), sandbox: true, contextIsolation: true },
        })
    view.setBorderRadius?.(PAGE_RADIUS)
    view.setBackgroundColor('#ffffff')
    this.views.set(viewId, view)
    this.wireView(viewId, appId, view)
    for (const hook of this.viewHooks) hook(viewId, view, partition)
    return view
  }

  /** A tab showing one of Orbit's own pages (settings). It has no app login, extensions or notifications. */
  private createInternalView(viewId: string, page: M.InternalPage): WebContentsView {
    const view = new WebContentsView({
      webPreferences: { preload: join(__dirname, '../preload/sidebar.js'), sandbox: true, contextIsolation: true },
    })
    view.setBorderRadius?.(PAGE_RADIUS)
    view.setBackgroundColor('#ffffff')
    this.views.set(viewId, view)
    this.internal.add(viewId)
    const wc = view.webContents
    loadPage(wc, 'settings', { hash: page === 'extensions' ? 'extensions' : undefined })
    this.info.set(viewId, { url: M.internalUrl(page), title: '設定', canGoBack: false, canGoForward: false, loading: false, unread: 0 })
    // Orbit's pages never go anywhere else; links in them open in the default browser.
    wc.on('will-navigate', (e, url) => {
      if (url !== wc.getURL()) e.preventDefault()
    })
    wc.setWindowOpenHandler(({ url }) => {
      if (M.isWebUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    wc.once('destroyed', () => {
      this.internal.delete(viewId)
      if (this.disposed || this.views.get(viewId) !== view) return
      this.views.delete(viewId)
      this.info.delete(viewId)
      if (this.state.tabs[viewId]) this.setState(M.closeTab(this.state, viewId))
    })
    wc.on('focus', () => this.paneFocused(viewId))
    this.watchPointer(viewId, wc)
    this.scheduleRuntime()
    return view
  }

  /** You clicked into another pane of the Split View: it is the one you are in now. */
  private paneFocused(viewId: string): void {
    if (this.overlay.kind !== 'none' || !this.isVisible(viewId) || M.currentView(this.state) === viewId) return
    const panel = this.sidePanel()
    this.setState(M.selectView(this.state, viewId), false)
    // The side panel goes with the pane you are in.
    if (this.sidePanel() !== panel) return this.show()
    for (const hook of this.selectHooks) hook(this.views.get(viewId))
    this.scheduleRuntime()
  }

  private watchPointer(viewId: string, wc: WebContents): void {
    wc.on('input-event', (_e, input) => {
      if (input.type === 'mouseLeave') this.setHovered(undefined, viewId)
      else if (input.type === 'mouseMove' || input.type === 'mouseEnter') this.setHovered(viewId)
    })
  }

  /** `leaving`: only if the pointer was over that one. */
  private setHovered(viewId: string | undefined, leaving?: string): void {
    const next = viewId && Split.currentPanes(this.state).length > 1 && this.isVisible(viewId) ? viewId : undefined
    if (next === this.hovered || (leaving && this.hovered !== leaving)) return
    this.hovered = next
    this.scheduleRuntime()
  }

  /** Show the settings tab (there is only one), scrolled to a section. */
  openSettings(page: M.InternalPage = 'settings'): void {
    this.closeOverlay()
    this.leaveHome()
    const { state, id, created } = M.openSettingsTab(this.state, page)
    this.setState(state)
    const view = this.ensureView(id)
    if (!created && view) {
      // Setting the same hash fires no hashchange, so ask the page to scroll itself as well.
      const hash = page === 'extensions' ? 'extensions' : ''
      void view.webContents.executeJavaScript(`history.replaceState(null, '', '#${hash}'); window.dispatchEvent(new Event('hashchange'))`).catch(() => {})
      this.info.set(id, { ...this.info.get(id)!, url: M.internalUrl(page) })
      this.scheduleRuntime()
    }
  }

  /** The login a new tab should use: the app on screen, else the first app of this space, else any app. */
  loginForNewTab(): string | undefined {
    const s = this.state
    const id = this.activeViewId() ?? M.currentView(s)
    const own = id ? M.appIdOfView(s, id) : undefined
    if (own) return own
    // From an empty pane: the login of the page beside it.
    const group = id ? groupOf(M.activeSpace(s), id) : undefined
    const beside = group && [neighbour(group, id!), ...group.panes.map((p) => p.view)].map((v) => v && M.appIdOfView(s, v)).find((a): a is string => !!a)
    if (beside) return beside
    const here = M.viewsInSpace(s, M.activeSpace(s)).map((v) => M.appIdOfView(s, v)).find((a): a is string => !!a)
    return here ?? Object.keys(s.apps).map((a) => M.loginOf(s, a))[0]
  }

  /** Open a URL from the command bar where it was chosen to go. */
  openIn(url: string, target: OpenTarget): void {
    const page = M.internalPage(url)
    if (page) return this.openSettings(page)
    const normal = M.normalizeUrl(url)
    if (target.kind === 'browser') {
      this.closeOverlay()
      openInBrowser(target.id, normal)
      return
    }
    if (target.kind === 'device') {
      this.closeOverlay()
      if (M.isWebUrl(normal)) this.sendToDevice(target.id, normal)
      return
    }
    if (target.kind === 'newApp') {
      if (!M.isWebUrl(normal)) return
      this.run({ type: 'addApp', name: '', url: normal, spaceId: this.state.activeSpaceId, favorite: false })
      return
    }
    // A space: its first app's login (the one at the top of its sidebar).
    const space = target.kind === 'space' ? this.state.spaces.find((sp) => sp.id === target.spaceId) : undefined
    const appId = target.kind === 'space' ? space?.appIds.find((a) => this.state.apps[a]) : target.appId
    if (!appId || !M.loginApp(this.state, appId)) return
    // chrome:// pages Electron has (chrome://gpu …) are allowed here only, because you typed them.
    if (!M.isWebUrl(normal) && !M.isChromeUrl(normal)) return
    this.closeOverlay()
    this.leaveHome()
    // The new tab goes into the space you picked, or the space the app lives in (favorites: where you are).
    // An app that shares this login is here already: no need to go to where the login's own app lives.
    const here = M.activeSpace(this.state)
    const login = M.loginOf(this.state, appId)
    const usesLogin = (id: string | undefined) => !!id && !!this.state.apps[id] && M.loginOf(this.state, id) === login
    const shares = (sp: Space) => sp.appIds.some(usesLogin)
    // The login's own app may be gone: then where an app that still uses it lives.
    const home = space ?? (shares(here) || this.state.favoriteIds.some(usesLogin) ? here : this.state.spaces.find((sp) => (this.state.apps[appId] ? sp.appIds.includes(appId) : shares(sp))))
    const base = home && home.id !== this.state.activeSpaceId ? M.selectSpace(this.state, home.id) : this.state
    // Closing it goes back to the app you were in, when it is that one's login.
    const current = M.currentView(this.state)
    const { state, id } = M.addTab(base, { appId, opener: usesLogin(current) ? current : undefined, url: normal })
    this.setState(state)
    this.ensureView(id)
  }

  private picker?: BrowserWindow
  /** When each link still waiting for an answer came, to spot the same click handed over twice. */
  private readonly pendingAt = new Map<string, number>()
  /** When Orbit last came to the front, and when the last link came (to tell a click elsewhere from Orbit). */
  private becameActiveAt = 0
  lastLinkAt = 0

  noteBecameActive(): void {
    this.becameActiveAt = Date.now()
  }

  /** How many links have asked where to open (since start). */
  linksAsked = 0

  /** The "where to open?" window is up. */
  get asking(): boolean {
    return !!this.picker && !this.picker.isDestroyed()
  }
  private pickerUrl?: string
  /** Orbit was the app in front when the link came: then it stays in front after you choose. */
  private wasActive = false

  /**
   * A link clicked in another app (Orbit is the default browser): ask where to open it in a small window
   * near the pointer, like Switchbar. Choosing closes it; another browser opens without Orbit coming forward.
   */
  askWhere(url: string, queued = false): void {
    // A web link, or a local HTML file (Orbit is the default browser, so files come here too).
    if (this.disposed || !(M.isWebUrl(url) || isHtmlFile(url))) return
    // The same link handed over twice for one click asks once: only while that question is still open, so
    // clicking it again after you have answered (or closed the window) always asks again.
    const now = Date.now()
    if (!queued) {
      const at = this.pendingAt.get(url)
      if (at !== undefined && now - at < 1500) {
        // Not asked twice, but the window that asks comes forward (it may be minimised).
        this.bringPicker()
        return
      }
      this.pendingAt.set(url, now)
    }
    // One question at a time: links that come meanwhile wait their turn, none is lost.
    if (this.picker && !this.picker.isDestroyed()) {
      this.linkQueue.push(url)
      // It may be minimised or behind other windows: bring it back, so the new link is not ignored.
      this.bringPicker()
      return
    }
    this.linksAsked++
    // A link that waited its turn keeps what was true when the first one came (the window that had focus
    // then is the one just closed).
    if (!queued) {
      this.lastLinkAt = now
      // macOS brings Orbit to the front just before it hands the link over: you were only "in Orbit" if it was
      // in front before that. (A link within half a second of switching to Orbit yourself counts as a click
      // elsewhere: rare, and the two cannot be told apart.)
      this.wasActive = BrowserWindow.getFocusedWindow() === this.win && now - this.becameActiveAt > 500
      noteLaunch(`asked (was in Orbit ${this.wasActive})`)
      // On macOS the app comes to the front with the window that asks, and all its windows with it. If you
      // were in another app, keep Orbit's own window out of it: only "where to open?" shows (it returns when
      // you go back to Orbit, or pick one of its spaces).
      // Hidden even when it looks hidden already: after "Hide Orbit" (what choosing another browser does), the
      // window still counts as on screen for macOS and would come back with the app.
      if (process.platform === 'darwin' && !this.wasActive && !this.win.isDestroyed()) this.win.hide()
    }
    // A window of its own, 21:9, in the middle of the screen you are on (not tied to Orbit's window).
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width = Math.min(PICKER_WIDTH, area.width - 32)
    const height = Math.round((width * 9) / 21)
    const x = Math.round(area.x + (area.width - width) / 2)
    const y = Math.round(area.y + (area.height - height) / 2)
    const win = new BrowserWindow({
      width,
      height,
      x,
      y,
      useContentSize: true,
      show: false,
      title: 'どこで開く？',
      // An ordinary window with a title bar: it can be closed and minimised. Only maximising is off (and
      // resizing, so it stays 21:9).
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      backgroundColor: '#f4f4f8',
      webPreferences: { preload: join(__dirname, '../preload/sidebar.js'), sandbox: true, contextIsolation: true },
    })
    win.setMenuBarVisibility(false)
    this.picker = win
    this.pickerUrl = url
    loadPage(win.webContents, 'picker', { query: { url } })
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return
      win.show()
      win.focus()
    })
    // Coming back to Orbit's own window while this one waits means Orbit stays in front afterwards.
    const sawMain = () => {
      this.wasActive = true
    }
    if (!this.win.isDestroyed()) this.win.on('focus', sawMain)
    win.once('closed', () => {
      if (!this.win.isDestroyed()) this.win.removeListener('focus', sawMain)
    })
    // Closed with its own close button: the same as Esc (the next waiting link asks, or Orbit steps back).
    win.once('closed', () => {
      if (this.picker !== win) return
      if (!this.closePicker() && process.platform === 'darwin' && !this.wasActive) app.hide()
    })
  }

  private linkQueue: string[] = []

  /** Bring the "where to open?" window back to the front (from minimised, too). */
  private bringPicker(): void {
    const win = this.picker
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  /** Put the window away; the next waiting link (if any) asks next. Returns whether one did. */
  private closePicker(): boolean {
    const win = this.picker
    // Answered (or closed): clicking that link again asks again.
    // (Kept while the same link waits again in the queue: that copy still counts.)
    if (this.pickerUrl && !this.linkQueue.includes(this.pickerUrl)) this.pendingAt.delete(this.pickerUrl)
    this.picker = undefined
    this.pickerUrl = undefined
    // Gone at once when you have chosen (hidden first, so it never lingers while the next app comes up).
    if (win && !win.isDestroyed()) {
      win.hide()
      win.destroy()
    }
    const next = this.linkQueue.shift()
    if (!next) return false
    // Already accepted (and checked for doubles) when it came.
    this.askWhere(next, true)
    return true
  }

  /** The floating sidebar's page, made the first time the sidebar is hidden, ready for when you point at the edge. */
  private makeFloatView(): WebContentsView {
    if (this.floatView) return this.floatView
    const view = new WebContentsView({
      webPreferences: { preload: join(__dirname, '../preload/sidebar.js'), sandbox: true, contextIsolation: true, transparent: true },
    })
    view.setBackgroundColor('#00000000')
    loadPage(view.webContents, 'index', { query: { float: '1' } })
    this.floatView = view
    if (!this.win.isDestroyed()) this.layout()
    return view
  }

  /** Slide the sidebar in over the page (only while it is hidden), or take it away. */
  setFloating(show: boolean): void {
    const can = show && this.state.settings.sidebarHidden && !this.home && this.overlay.kind === 'none' && !this.disposed
    if (can === this.floating) return
    this.floating = can
    clearInterval(this.floatTimer)
    if (can) {
      const floatView = this.makeFloatView()
      this.release(floatView.webContents)
      this.win.contentView.addChildView(floatView)
      this.layout()
      // If the pointer goes off without crossing the sidebar (no mouseleave there), slide it away all the same.
      let away = 0
      // Development screenshots only (ORBIT_FLOAT_HOLD=1): keep it out, as if the pointer stayed on it.
      const hold = !app.isPackaged && !!process.env.ORBIT_FLOAT_HOLD
      this.floatTimer = setInterval(() => {
        if (this.disposed || this.win.isDestroyed()) return clearInterval(this.floatTimer)
        if (hold || this.dragging) return
        const p = screen.getCursorScreenPoint()
        const c = this.win.getContentBounds()
        const b = floatView.getBounds()
        // The page's corners drawn on the right (PAGE_RADIUS) are not the sidebar: the pointer there has left it.
        const inside = p.x >= c.x && p.x < c.x + b.width - PAGE_RADIUS && p.y >= c.y + b.y && p.y < c.y + b.y + b.height
        away = inside ? 0 : away + 1
        if (away === 3) void floatView.webContents.executeJavaScript(`window.dispatchEvent(new Event('orbit-float-leave'))`).catch(() => {})
        // Should the slide-out never report back, take it away anyway.
        if (away >= 12) this.setFloating(false)
      }, 100)
    } else if (!this.disposed && this.floatView) {
      this.win.contentView.removeChildView(this.floatView)
    }
    this.scheduleRuntime()
  }

  private wireView(viewId: string, appId: string, view: WebContentsView): void {
    const wc = view.webContents
    const update = (patch: Partial<ViewInfo>) => {
      const prev = this.info.get(viewId) ?? { url: '', title: '', canGoBack: false, canGoForward: false, loading: false, unread: 0 }
      const next = { ...prev, ...patch }
      this.info.set(viewId, {
        ...next,
        away: !!this.state.apps[viewId] && isAwayFromHome(this.homeLanding.get(viewId), next.url),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      })
      this.scheduleRuntime()
    }
    const navigated = () => {
      const url = wc.getURL()
      update({ url })
      // An extension's page is no place to come back to from the history: it opens only from its extension.
      if (!extensionOf(url)) this.history.add(appId, url, wc.getTitle())
      if (this.state.tabs[viewId]) this.store.set(M.updateTab(this.state, viewId, { url }))
    }
    wc.on('did-navigate', () => {
      this.typed.delete(viewId)
      navigated()
    })
    wc.on('before-input-event', (e, input) => {
      if (this.keyHooks.some((hook) => hook(wc, input))) return e.preventDefault()
      // A character, or a key that edits text (Backspace, Enter…); not shortcuts with ⌘ or Ctrl.
      if (input.type === 'keyDown' && !input.meta && !input.control && (input.key.length === 1 || input.key === 'Backspace' || input.key === 'Delete' || input.key === 'Enter')) this.typed.add(viewId)
    })
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => isMainFrame && navigated())
    wc.on('input-event', (_e, input) => {
      if (this.homeLoading.has(viewId) && (input.type === 'mouseDown' || input.type === 'keyDown')) this.homeLoading.set(viewId, true)
    })
    wc.on('did-start-loading', () => update({ loading: true }))
    wc.on('did-stop-loading', () => {
      // The registered URL has finished loading (redirects and all): that is the app's home now.
      const touched = this.homeLoading.get(viewId)
      if (touched === false) this.homeLanding.set(viewId, wc.getURL())
      this.homeLoading.delete(viewId)
      update({ loading: false })
    })
    wc.on('page-title-updated', (_e, title) => {
      update({ title, unread: unreadFromTitle(title) })
      this.history.setTitle(appId, wc.getURL(), title)
      if (this.state.tabs[viewId] && this.state.tabs[viewId].title !== title) this.setStateQuietly(M.updateTab(this.state, viewId, { title }))
    })
    wc.on('page-favicon-updated', (_e, favicons) => {
      const favicon = favicons[0]
      if (!favicon) return
      update({ favicon })
      if (this.state.apps[viewId] && this.state.apps[viewId].favicon !== favicon) {
        this.setStateQuietly(M.updateApp(this.state, viewId, { favicon }))
      } else if (this.state.tabs[viewId] && this.state.tabs[viewId].favicon !== favicon) {
        this.setStateQuietly(M.updateTab(this.state, viewId, { favicon }))
      }
    })
    wc.on('did-create-window', (win) => {
      for (const hook of this.popupHooks) hook(win)
    })
    wc.setWindowOpenHandler(({ url, disposition, referrer }) => {
      // An extension's page may open its other pages; a web page may not.
      const action = decideOpen(url, disposition, opensOwnPage(wc, url, referrer.url))
      if (action === 'external') {
        void shell.openExternal(url)
        return { action: 'deny' }
      }
      if (action === 'popup') {
        return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true } }
      }
      if (action === 'deny') return { action: 'deny' }
      // A new tab: add it to the sidebar and keep the opener's login.
      // It goes to the opener's own space; a tab opened in the background never takes over the screen.
      const spaceId = M.spaceOfView(this.state, viewId) ?? this.state.activeSpaceId
      const select = disposition !== 'background-tab' && spaceId === this.state.activeSpaceId
      return {
        action: 'allow',
        outlivesOpener: true,
        createWindow: (options) => {
          const { state, id } = M.addTab(this.state, { appId, opener: viewId, url, spaceId, select })
          const given = (options as { webContents?: WebContents }).webContents
          const v = this.createPageView(id, appId, given)
          if (!given) void v.webContents.loadURL(url)
          this.setState(state)
          return v.webContents
        },
      }
    })
    wc.on('context-menu', (_e, params) => this.pageMenu(viewId, wc, params))
    wc.once('destroyed', () => {
      // The page went away on its own (window.close() or its opener closed it): drop the tab too.
      if (this.disposed || this.views.get(viewId) !== view) return
      this.views.delete(viewId)
      this.info.delete(viewId)
      this.homeLanding.delete(viewId)
      this.homeLoading.delete(viewId)
      this.notified.delete(viewId)
      if (this.state.tabs[viewId]) this.setState(M.closeTab(this.state, viewId))
      else this.scheduleRuntime()
    })
    wc.on('focus', () => this.paneFocused(viewId))
    this.watchPointer(viewId, wc)
    wc.on('render-process-gone', () => update({ loading: false }))
  }

  private destroyView(viewId: string): void {
    const view = this.views.get(viewId)
    if (!view) return
    this.win.contentView.removeChildView(view)
    this.views.delete(viewId)
    this.pipViews.delete(viewId)
    this.info.delete(viewId)
    this.homeLanding.delete(viewId)
    this.homeLoading.delete(viewId)
    this.notified.delete(viewId)
    this.seenAt.delete(viewId)
    this.typed.delete(viewId)
    if (!view.webContents.isDestroyed()) view.webContents.close()
    this.scheduleRuntime()
  }

  private lastOnScreen: string[] = []
  private onScreen: string[] = []
  /** Pages whose video Orbit put in Picture-in-Picture. */
  private readonly pipViews = new Set<string>()

  /** Arc's automatic Picture-in-Picture: a video playing in a page you leave goes on in a small window,
   *  and the window Orbit opened goes away when you come back. Off in the settings (or the site controls). */
  private autoPip(visible: string[]): void {
    const leaving = this.onScreen.filter((id) => !visible.includes(id))
    const coming = visible.filter((id) => !this.onScreen.includes(id))
    this.onScreen = visible
    const run = (id: string, code: string, gesture: boolean) => {
      const wc = this.views.get(id)?.webContents
      if (!wc || wc.isDestroyed() || !/^https?:/.test(wc.getURL())) return Promise.resolve(false)
      return wc.executeJavaScriptInIsolatedWorld(PIP_WORLD, [{ code }], gesture).then((r) => r === true, () => false)
    }
    // Only Picture-in-Picture needs a user gesture; closing it again needs none, and only pages Orbit put there are asked.
    // A page is noted as soon as it is asked, so coming back before Picture-in-Picture has started still closes it.
    if (this.state.settings.autoPip)
      for (const id of leaving) {
        this.pipViews.add(id)
        void run(id, PIP_ENTER, true).then((started) => {
          if (!started && !this.onScreen.includes(id)) this.pipViews.delete(id)
        })
      }
    for (const id of coming) if (this.pipViews.delete(id)) void run(id, PIP_EXIT, false)
  }

  /** Put the right views in the window. */
  show(): void {
    const visible = this.home || this.launching ? [] : Split.currentPanes(this.state).map((p) => p.view).filter((v) => !isBlank(v))
    this.autoPip(visible)
    for (const [id, view] of this.views) if (!visible.includes(id)) this.win.contentView.removeChildView(view)
    for (const id of visible) {
      const view = this.ensureView(id)
      if (view) this.win.contentView.addChildView(view)
    }
    const panel = this.sidePanel()
    for (const p of this.sidePanels.values()) if (p !== panel) this.win.contentView.removeChildView(p)
    if (panel) this.win.contentView.addChildView(panel)
    if (this.floating && this.floatView) this.win.contentView.addChildView(this.floatView)
    if (this.overlay.kind !== 'none') this.win.contentView.addChildView(this.overlayView)
    if (this.peek) this.win.contentView.addChildView(this.peek.view)
    this.layout()
    const activeId = this.activeViewId()
    const active = activeId ? this.views.get(activeId) : undefined
    if (this.win.isFocused()) for (const id of visible) this.notified.delete(id)
    const now = Date.now()
    // The views leaving the screen were seen until now (sleep counts from when you last looked).
    for (const id of this.views.keys()) if (visible.includes(id) || this.lastOnScreen.includes(id)) this.seenAt.set(id, now)
    this.lastOnScreen = visible
    if (this.hovered && !(visible.length > 1 && visible.includes(this.hovered))) this.hovered = undefined
    for (const hook of this.selectHooks) hook(active)
    if (this.overlay.kind === 'none' && active && this.win.isFocused()) active.webContents.focus()
    this.scheduleRuntime()
  }

  // ---------- side panel ----------

  /** An extension's side panel, per app: it shows beside that app's pages and stays with them. */
  private readonly sidePanels = new Map<string, WebContentsView>()

  setSidePanel(appId: string, view: WebContentsView | undefined): void {
    const old = this.sidePanels.get(appId)
    if (old === view) return
    if (old && !this.win.isDestroyed()) this.win.contentView.removeChildView(old)
    if (view) {
      view.setBorderRadius?.(PAGE_RADIUS)
      this.sidePanels.set(appId, view)
    } else this.sidePanels.delete(appId)
    if (!this.disposed && !this.win.isDestroyed()) this.show()
  }

  hasSidePanel(view: WebContentsView): boolean {
    return [...this.sidePanels.values()].includes(view)
  }

  /** The side panel that goes with the page on screen. */
  private sidePanel(): WebContentsView | undefined {
    if (this.home || this.launching) return undefined
    const id = M.currentView(this.state)
    const appId = id && M.appIdOfView(this.state, id)
    return appId ? this.sidePanels.get(appId) : undefined
  }

  /** Where one of Orbit's own UI pages is in the window: positions inside it start there. */
  viewOffset(wc: WebContents): { x: number; y: number } {
    if (this.floatView && wc === this.floatView.webContents) return this.floatView.getBounds()
    return { x: 0, y: 0 }
  }

  /** The area for pages (without the side panel, when there is one). */
  contentRect(): { x: number; y: number; width: number; height: number } {
    const r = this.pageArea()
    return this.sidePanel() ? { ...r, width: r.width - this.panelWidth(r.width) - PAD } : r
  }

  private panelWidth(area: number): number {
    return Math.round(Math.min(380, area * 0.45))
  }

  private pageArea(): { x: number; y: number; width: number; height: number } {
    const [w, h] = this.win.getContentSize()
    const s = this.state.settings
    const left = s.sidebarHidden ? PAD : M.sidebarWidthFor(s.sidebarWidth, w)
    const top = s.sidebarHidden ? TOP_BAR : PAD
    return { x: left, y: top, width: Math.max(100, w - left - PAD), height: Math.max(100, h - top - PAD) }
  }

  layout(): void {
    const r = this.contentRect()
    const own = Split.currentPanes(this.state)
    const panes = this.preview?.panes ?? own
    // Several panes each have a bar on top, drawn by the window's own page (so are the dividers and the empty panes).
    const bar = panes.length > 1 ? PANE_BAR : 0
    const spans = paneSpans(r.width, panes)
    const place = (rect: Rect) => (this.intro === undefined ? rect : growing(rect, r, this.intro))
    panes.forEach((p, i) => {
      const view = this.views.get(p.view)
      if (!view) return
      view.setVisible(true)
      view.setBounds(place({ x: r.x + spans[i].x, y: r.y + bar, width: spans[i].width, height: Math.max(1, r.height - bar) }))
    })
    // Dragged out of its Split View: the others have closed up, and it is out of sight until you let go.
    for (const p of own) if (!panes.some((q) => q.view === p.view)) this.views.get(p.view)?.setVisible(false)
    const all = this.pageArea()
    const wide = this.panelWidth(all.width)
    this.sidePanel()?.setBounds({ x: all.x + all.width - wide, y: all.y, width: wide, height: all.height })
    const [w, h] = this.win.getContentSize()
    this.overlayView.setBounds({ x: 0, y: 0, width: w, height: h })
    // The sliding sidebar is flush with the left edge; PAGE_RADIUS more on its right for the page's corners it draws
    // round again where it cuts across the page (see .float-wrap in styles.css).
    this.floatView?.setBounds({ x: 0, y: TOP_BAR, width: Math.min(w, M.sidebarWidthFor(this.state.settings.sidebarWidth, w) + PAGE_RADIUS), height: Math.max(100, h - TOP_BAR) })
    if (this.peek && this.overlay.kind === 'peek') {
      const f = this.peekRect()
      this.peek.view.setBounds({ x: f.x, y: f.y + PEEK_BAR, width: f.width, height: f.height - PEEK_BAR })
      const old = this.overlay.rect
      if (old.x !== f.x || old.y !== f.y || old.width !== f.width || old.height !== f.height) {
        this.overlay = { ...this.overlay, rect: f }
        this.broadcast(CH.overlay, this.overlay)
      }
    }
  }

  /** The Peek card: centred over the pages, a little smaller than them. */
  private peekRect(): Rect {
    const r = this.contentRect()
    const width = Math.round(Math.min(r.width - 48, Math.max(r.width * 0.78, 480)))
    const height = Math.round(r.height - 56)
    return { x: Math.round(r.x + (r.width - width) / 2), y: r.y + 28, width, height }
  }

  /** The view that back, reload and the URL field act on: the focused pane in Split View. */
  activeViewId(): string | undefined {
    if (this.home || this.launching) return undefined
    return M.currentView(this.state)
  }

  currentWebContents(): WebContents | undefined {
    const id = this.activeViewId()
    return id ? this.views.get(id)?.webContents : undefined
  }

  private readonly preparedPartitions = new Set<string>()
  /** What a session's first page waits for (set by the extensions feature). */
  beforeFirstLoad: (session: Electron.Session) => Promise<void> = async () => {}
  /** Keys pressed in a page, offered to features (extension shortcuts); true when one took it. */
  readonly keyHooks: ((wc: WebContents, input: Electron.Input) => boolean)[] = []
  /** Popup windows a page opened, so features (extensions) can work in them. */
  readonly popupHooks: ((win: BrowserWindow) => void)[] = []
  /** Called once for each app session, so features (extensions) can set it up. */
  readonly partitionHooks: ((session: Electron.Session, appId: string) => void)[] = []

  private preparePartition(appId: string): void {
    const partition = M.partitionOf(appId)
    const session = preparePartition(partition, () => (this.win.isDestroyed() ? undefined : this.win), () => M.loginApp(this.state, appId)?.name ?? 'アプリ')
    if (this.preparedPartitions.has(partition)) return
    this.preparedPartitions.add(partition)
    for (const hook of this.partitionHooks) hook(session, appId)
  }

  /** Called when an app is gone; its session is still there until Orbit quits. */
  readonly forgetHooks: ((appId: string) => void)[] = []

  private forgetApp(appId: string): void {
    this.history.removeApp(appId)
    this.preparedPartitions.delete(M.partitionOf(appId))
    for (const hook of this.forgetHooks) hook(appId)
  }

  overlayWebContents(): WebContents {
    return this.overlayView.webContents
  }

  viewOf(viewId: string): WebContentsView | undefined {
    return this.views.get(viewId)
  }

  // ---------- peek ----------

  /** Show a link over the page without leaving it (Shift+click). It keeps the app's login. */
  openPeek(url: string, appId: string): void {
    if (!M.isWebUrl(url)) return
    this.closePeek()
    this.preparePartition(appId)
    const view = new WebContentsView({
      webPreferences: { partition: M.partitionOf(appId), preload: join(__dirname, '../preload/web.js'), sandbox: true, contextIsolation: true },
    })
    view.setBorderRadius?.(10)
    view.setBackgroundColor('#ffffff')
    const wc = view.webContents
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        e.preventDefault()
        this.closeOverlay()
      }
    })
    wc.on('page-title-updated', (_e, title) => {
      if (this.overlay.kind === 'peek') this.openOverlay({ ...this.overlay, title, url: wc.getURL() }, false)
    })
    wc.setWindowOpenHandler(({ url: next }) => {
      // Links from a peek open as a tab in the sidebar.
      if (decideOpen(next, 'foreground-tab') === 'tab') this.openTab(appId, next)
      return { action: 'deny' }
    })
    this.peek = { view, appId }
    void wc.loadURL(url)
    this.openOverlay({ kind: 'peek', url, rect: this.peekRect() }, false)
    this.win.contentView.addChildView(view)
    this.layout()
    wc.focus()
  }

  private closePeek(): void {
    if (!this.peek) return
    const { view } = this.peek
    this.peek = undefined
    this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  /** Add a temp tab for a URL in an app's login. */
  openTab(appId: string, url: string, select = true, opts: { extensionPage?: boolean; spaceId?: string; opener?: string } = {}): string | undefined {
    // `extensionPage`: checked by the extensions feature to be a page of an extension installed in this app.
    if (!M.isWebUrl(url) && !(opts.extensionPage && extensionOf(url))) return undefined
    if (select) this.leaveHome()
    const { state, id } = M.addTab(this.state, { appId, opener: opts.opener, url, select, spaceId: opts.spaceId })
    this.setState(state)
    this.ensureView(id)
    return id
  }

  // ---------- overlay ----------

  openOverlay(mode: OverlayMode, focus = true): void {
    this.setFloating(false)
    if (this.overlay.kind === 'peek' && mode.kind !== 'peek') this.closePeek()
    const pane = this.overlayPane()
    this.overlay = mode
    if (pane && pane !== this.overlayPane()) this.setState(Split.closePane(this.state, pane))
    this.release(this.overlayView.webContents)
    this.broadcast(CH.overlay, mode)
    this.win.contentView.addChildView(this.overlayView)
    if (this.peek) this.win.contentView.addChildView(this.peek.view)
    this.layout()
    if (focus) this.overlayView.webContents.focus()
  }

  /** The empty pane the command bar is choosing for. */
  private overlayPane(): string | undefined {
    return this.overlay.kind === 'command' ? this.overlay.pane : undefined
  }

  closeOverlay(): void {
    if (this.overlay.kind === 'none') return
    if (this.overlay.kind === 'peek') this.closePeek()
    const pane = this.overlayPane()
    this.overlay = { kind: 'none' }
    // Nothing chosen: the empty pane goes too. (Once filled, it is an empty pane no more.)
    if (pane) this.setState(Split.closePane(this.state, pane))
    this.broadcast(CH.overlay, this.overlay)
    this.win.contentView.removeChildView(this.overlayView)
    this.currentWebContents()?.focus()
  }

  // ---------- runtime info to the UI ----------

  runtime(): RuntimeState {
    const current = this.activeViewId()
    const appId = current ? M.appIdOfView(this.state, current) : undefined
    const wc = this.currentWebContents()
    return {
      views: Object.fromEntries([...this.info].map(([id, v]) => [id, { ...v, unread: this.unreadOf(id) }])),
      activePartition: appId ? M.partitionOf(appId) : undefined,
      activeWebContentsId: wc?.id,
      focusedViewId: current,
      platform: process.platform,
      extensionsVersion: this.extensionsVersion,
      home: this.home,
      launching: this.launching,
      floating: this.floating,
      hovered: this.hovered,
      naming: this.naming,
      preview: this.preview,
      panelSpace: this.win.isDestroyed() ? 0 : this.pageArea().width - this.contentRect().width,
      windowWidth: this.win.isDestroyed() ? 0 : this.win.getContentSize()[0],
      defaultBrowser: isDefaultBrowser(),
      site: this.siteInfo(),
      ...Object.assign({}, ...this.runtimeExtras.map((f) => f())),
    }
  }

  /** A feature's runtime info changed: send it to the UI. */
  refreshRuntime(): void {
    if (!this.disposed) this.scheduleRuntime()
  }

  private extensionsVersion = 0

  notifyExtensionsChanged(): void {
    this.extensionsVersion++
    this.scheduleRuntime()
  }

  /** Send the runtime info at once: what is drawn from it has to move together with the pages. */
  private sendRuntime(): void {
    clearTimeout(this.runtimeTimer)
    this.runtimeTimer = undefined
    this.broadcast(CH.runtime, this.runtime())
  }

  private scheduleRuntime(): void {
    if (this.runtimeTimer) return
    this.runtimeTimer = setTimeout(() => {
      this.runtimeTimer = undefined
      this.broadcast(CH.runtime, this.runtime())
      this.updateBadge()
    }, 60)
  }

  /** Total unread across apps that are not muted. Notifications may extend this. */
  unreadTotal(): number {
    let n = 0
    for (const id of this.info.keys()) {
      const appId = M.appIdOfView(this.state, id)
      const app = this.state.apps[id] ?? (appId ? M.loginApp(this.state, appId) : undefined)
      if (app && !app.muted) n += this.unreadOf(id)
    }
    return n
  }

  private updateBadge(): void {
    if (process.platform === 'darwin') app.dock?.setBadge(this.unreadTotal() > 0 ? String(this.unreadTotal()) : '')
  }

  /** Orbit's own UI: the window, the overlay, the floating sidebar and settings tabs. */
  private uiContents(): WebContents[] {
    const internal = [...this.internal].map((id) => this.views.get(id)?.webContents).filter((wc): wc is WebContents => !!wc)
    const picker = this.picker && !this.picker.isDestroyed() ? [this.picker.webContents] : []
    const float = this.floatView ? [this.floatView.webContents] : []
    return [this.win.webContents, this.overlayView.webContents, ...float, ...internal, ...picker]
  }

  private broadcast(channel: string, payload: unknown): void {
    for (const wc of this.uiContents()) {
      if (wc.isDestroyed()) continue
      // The overlay and the floating sidebar are out of the window most of the time: they get only the newest
      // state when they show, rather than drawing every change unseen. (Overlay modes always go at once.)
      if (channel !== CH.overlay && this.outOfSight(wc)) {
        const m = this.held.get(wc) ?? new Map<string, unknown>()
        m.set(channel, payload)
        this.held.set(wc, m)
      } else wc.send(channel, payload)
    }
  }

  private outOfSight(wc: WebContents): boolean {
    return (wc === this.overlayView.webContents && this.overlay.kind === 'none') || (wc === this.floatView?.webContents && !this.floating)
  }

  /** Send what a UI page missed while out of sight; call as it comes into the window. */
  private release(wc: WebContents): void {
    const m = this.held.get(wc)
    if (!m) return
    this.held.delete(wc)
    if (!wc.isDestroyed()) for (const [channel, payload] of m) wc.send(channel, payload)
  }

  // ---------- commands ----------

  private registerIpc(): void {
    // A new window (macOS reopen) replaces the old handlers.
    for (const ch of [CH.init, CH.suggest, CH.browsers]) ipcMain.removeHandler(ch)
    ipcMain.removeAllListeners(CH.cmd)
    ipcMain.handle(CH.init, (e): InitPayload | undefined => {
      if (!this.isOwnUi(e.sender)) return undefined
      return { state: this.state, runtime: this.runtime(), overlay: this.overlay }
    })
    ipcMain.handle(CH.suggest, (e, query: string) => {
      if (!this.isOwnUi(e.sender)) return []
      const current = this.activeViewId()
      const pane = this.overlayPane()
      if (pane) {
        const beside = this.loginForNewTab()
        return suggestForPane(this.state, Object.fromEntries(this.info), this.history.all(beside), query, pane)
      }
      // Every app's history (the current app's comes first): a page is found wherever you visited it.
      // Picked from the URL field it opens in the tab being edited, like typing its URL there.
      const appId = current ? M.appIdOfView(this.state, current) : undefined
      return suggest(this.state, Object.fromEntries(this.info), this.history.all(appId), query, current)
    })
    ipcMain.handle(CH.browsers, (e) => (this.isOwnUi(e.sender) ? browserTargets() : []))
    ipcMain.removeAllListeners(CH.peek)
    ipcMain.on(CH.peek, (e, url: string) => {
      // Only a page you can see, in its main frame, may open a Peek.
      const viewId = this.viewIdOf(e.sender)
      if (!viewId || !this.isVisible(viewId) || e.senderFrame !== e.sender.mainFrame || this.overlay.kind !== 'none') return
      const appId = M.appIdOfView(this.state, viewId)
      if (appId && typeof url === 'string' && decideOpen(url, 'foreground-tab') === 'tab') this.openPeek(url, appId)
    })
    ipcMain.on(CH.cmd, (e, cmd: Command) => {
      if (!this.isOwnUi(e.sender)) return
      this.run(cmd)
    })
  }

  /** Only Orbit's own sidebar and overlay may send commands or read state. */
  isOwnUi(wc: WebContents): boolean {
    return !this.disposed && this.uiContents().includes(wc)
  }

  run(cmd: Command): void {
    const s = this.state
    switch (cmd.type) {
      case 'selectView': {
        if (this.home) {
          // Only leave the Orbit screen for something that can actually be shown.
          if (!s.apps[cmd.viewId] && !s.tabs[cmd.viewId]) break
          // The Orbit screen shows apps from every space: go to the app's own space.
          this.goToView(cmd.viewId)
          break
        }
        const current = M.currentView(s)
        const app = s.apps[cmd.viewId]
        // Clicking the app you are on takes it back home once you have left its site (Arc does this).
        if (current === cmd.viewId && app && shouldGoHome(app.url, this.info.get(cmd.viewId)?.url)) {
          this.loadHome(cmd.viewId)
        }
        this.setState(M.selectView(s, cmd.viewId))
        break
      }
      case 'goHome': {
        if (!s.apps[cmd.appId]) break
        // An app not loaded yet goes to its registered URL just by being shown.
        const loaded = this.views.has(cmd.appId)
        if (this.home) this.goToView(cmd.appId)
        else this.setState(M.selectView(s, cmd.appId))
        if (loaded) this.loadHome(cmd.appId)
        break
      }
      case 'selectSpace':
        this.setState(M.selectSpace(s, cmd.spaceId))
        break
      case 'shiftSpace': {
        const i = s.spaces.findIndex((x) => x.id === s.activeSpaceId)
        const next = s.spaces[(i + cmd.delta + s.spaces.length) % s.spaces.length]
        this.setState(M.selectSpace(s, next.id))
        break
      }
      case 'closeTab':
        this.setState(M.closeTab(s, cmd.tabId))
        this.destroyView(cmd.tabId)
        break
      case 'back':
        this.currentWebContents()?.navigationHistory.goBack()
        break
      case 'forward':
        this.currentWebContents()?.navigationHistory.goForward()
        break
      case 'reload':
        this.currentWebContents()?.reload()
        break
      case 'toggleSidebar':
        this.setState({ ...s, settings: { ...s.settings, sidebarHidden: !s.settings.sidebarHidden } })
        break
      case 'floatSidebar':
        this.setFloating(cmd.show)
        break
      case 'openSettings':
        this.openSettings(cmd.page)
        break
      case 'pickLink': {
        if (typeof cmd.url !== 'string' || !cmd.target) break
        const url = this.picker?.isDestroyed() === false ? this.pickerUrl : undefined
        // Only the link the window was opened for, never another URL sent in its name.
        if (!url || url !== cmd.url) break
        // A local file only goes to another browser: Orbit's apps are for websites.
        const file = isHtmlFile(url)
        if (file && cmd.target.kind !== 'browser') break
        const more = this.closePicker()
        if (cmd.target.kind === 'browser' || cmd.target.kind === 'device') {
          if (cmd.target.kind === 'browser') openInBrowser(cmd.target.id, url, { htmlFile: file })
          else this.sendToDevice(cmd.target.id, url)
          // Back to what you were doing: Orbit stays out of the way unless it was in front already.
          if (process.platform === 'darwin' && !this.wasActive && !more) app.hide()
          break
        }
        this.openIn(url, cmd.target)
        this.win.show()
        this.win.focus()
        break
      }
      case 'closePicker':
        if (!this.closePicker() && process.platform === 'darwin' && !this.wasActive) app.hide()
        break
      case 'openBrowserSettings':
        openBrowserSettings()
        for (const ms of [3000, 10000, 30000]) setTimeout(() => this.scheduleRuntime(), ms)
        break
      case 'makeDefaultBrowser':
        makeDefaultBrowser()
        // macOS asks first; look again once you have had a moment to answer.
        for (const ms of [500, 3000, 10000]) setTimeout(() => this.scheduleRuntime(), ms)
        break
      case 'openIn':
        if (typeof cmd.url === 'string' && cmd.target) this.openIn(cmd.url, cmd.target)
        break
      case 'openOverlay':
        this.openOverlay(cmd.mode)
        break
      case 'closeOverlay':
        this.closeOverlay()
        break
      case 'addApp': {
        if (!M.isWebUrl(M.normalizeUrl(cmd.url))) return
        const added = M.addApp(s, { name: cmd.name, url: cmd.url, spaceId: cmd.spaceId, favorite: cmd.favorite })
        const id = added.id
        this.closeOverlay()
        // A new app in this space opens straight away, leaving the Orbit screen.
        if (M.currentView(added.state) === id) this.leaveHome()
        this.setState(added.state)
        this.ensureView(id)
        // Added from the Orbit screen: go to it, in whichever space it went into.
        if (cmd.open) this.goToView(id)
        break
      }
      case 'updateApp': {
        if (!M.isWebUrl(M.normalizeUrl(cmd.url))) return
        const before = s.apps[cmd.appId]
        this.closeOverlay()
        this.setState(M.updateApp(s, cmd.appId, { name: cmd.name, url: cmd.url }))
        if (before && before.url !== this.state.apps[cmd.appId]?.url && this.views.has(cmd.appId)) this.loadHome(cmd.appId)
        break
      }
      case 'addSpace':
        this.closeOverlay()
        this.setState(M.addSpace(s, { name: cmd.name, icon: cmd.icon, color: cmd.color }).state)
        break
      case 'updateSpace':
        this.closeOverlay()
        this.setState(M.updateSpace(s, cmd.spaceId, { name: cmd.name, icon: cmd.icon, color: cmd.color }))
        break
      case 'favoriteAt': {
        const next = M.setFavorite(s, cmd.appId, true)
        this.setState({ ...next, favoriteIds: M.moveInList(next.favoriteIds, cmd.appId, cmd.index) })
        break
      }
      case 'place':
        this.setState(Split.place(s, cmd.item, { list: cmd.list, before: cmd.before, unpin: cmd.unpin }))
        break
      case 'join':
        if (!this.home) this.setState(Split.joinViews(s, cmd.view, cmd.target, cmd.index))
        break
      case 'addPane':
        this.addPane(cmd.after)
        break
      case 'closePane':
        if (isBlank(cmd.view)) this.closeOverlay()
        else if (s.tabs[cmd.view]) this.run({ type: 'closeTab', tabId: cmd.view })
        else this.setState(Split.closePane(s, cmd.view))
        break
      case 'resizePanes':
        // Dragging a divider: only the page bounds move, so skip re-showing the views.
        this.setState(Split.resizePanes(s, cmd.group, cmd.widths), false)
        this.layout()
        break
      case 'addFolder': {
        const { state, id } = Split.addFolder(s)
        this.setState(state)
        this.nameFolder(id)
        break
      }
      case 'updateFolder':
        if (typeof cmd.name === 'string' && this.naming === cmd.id) this.naming = undefined
        this.setState(Split.updateFolder(s, cmd.id, cmd))
        break
      case 'hover':
        this.setHovered(cmd.view)
        break
      case 'drag': {
        this.dragging = cmd.on
        const known = (v: string) => !!s.apps[v] || !!s.tabs[v]
        const ok = cmd.on && !this.home && cmd.preview && cmd.preview.panes.every((p) => known(p.view) && Number.isFinite(p.w) && p.w > 0)
        const next = ok ? cmd.preview : undefined
        if (!next && !this.preview) break
        this.preview = next
        this.layout()
        this.sendRuntime()
        break
      }
      case 'setFavorite':
        this.setState(M.setFavorite(s, cmd.appId, cmd.favorite))
        break
      case 'pick': {
        const p = cmd.suggestion
        const pane = this.overlayPane()
        if (pane) {
          this.fillPane(pane, p)
          break
        }
        this.closeOverlay()
        if (p.kind === 'app' || p.kind === 'tab') this.goToView(p.target)
        else this.navigate(p.target)
        break
      }
      case 'runAction': {
        const next = commandFor(s, cmd.id, this.activeViewId())
        this.closeOverlay()
        if (next) this.run(next)
        break
      }
      case 'navigate':
        this.closeOverlay()
        this.navigate(cmd.url)
        break
      case 'settings': {
        const next = M.patchSettings(s.settings, cmd.patch)
        const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => next[k] !== s.settings[k])
        if (!changed.length) break
        if (changed.length === 1 && changed[0] === 'sidebarWidth') {
          // Dragging the sidebar edge: only the page bounds move, so skip re-showing the views.
          this.setState({ ...s, settings: next }, false)
          this.layout()
        } else {
          this.setState({ ...s, settings: next })
        }
        break
      }
      case 'copyUrl': {
        const id = this.activeViewId()
        const url = id ? this.info.get(id)?.url || s.apps[id]?.url || s.tabs[id]?.url : undefined
        if (url) copyText(url)
        break
      }
      case 'siteControls':
        if (!this.siteTarget()) break
        this.openOverlay({ kind: 'site', x: cmd.x, y: cmd.y, align: cmd.align })
        // Camera and microphone may have been allowed (or the zoom changed) since the UI last heard.
        this.refreshRuntime()
        break
      case 'siteZoom': {
        const t = this.siteTarget()
        if (!t || t.origin !== cmd.origin) break
        const f = cmd.step === 0 ? 1 : t.wc.getZoomFactor() + cmd.step * 0.1
        t.wc.setZoomFactor(Math.min(3, Math.max(0.3, Math.round(f * 10) / 10)))
        this.refreshRuntime()
        break
      }
      case 'siteMedia': {
        // The popover showed one site; if the page has gone elsewhere since, allow nothing there.
        const t = this.siteTarget()
        if (!t || t.origin !== cmd.origin) break
        if (cmd.allow) grantFor(t.partition, t.url)
        else revokeFor(t.partition, t.url)
        this.refreshRuntime()
        break
      }
      case 'clearSiteData':
        this.closeOverlay()
        this.clearSiteData()
        break
      case 'emojiPanel':
        if (app.isEmojiPanelSupported()) app.showEmojiPanel()
        break
      case 'contextMenu':
        this.sidebarMenu(cmd.target, cmd.id)
        break
      default:
        this.extraCommands(cmd)
    }
  }

  /** Commands handled by optional features (peek, split, extensions). */
  extraCommands: (cmd: Command) => void = (cmd) => {
    if (cmd.type === 'peekToTab' && this.peek) {
      // Like Biscuit, the page reloads as a tab; what was typed in the peek is not carried over.
      const url = this.peek.view.webContents.getURL()
      const appId = this.peek.appId
      this.closeOverlay()
      this.openTab(appId, url)
    }
  }

  /** An empty pane beside a page, with the command bar over it to choose what goes there. */
  private addPane(after?: string): void {
    if (this.home || this.launching) return
    this.closeOverlay()
    const { state, id } = Split.addPane(this.state, after)
    if (!id) return
    this.setState(state)
    this.openOverlay({ kind: 'command', editUrl: false, pane: id })
  }

  /** Chosen in the command bar over an empty pane: a page to show there, or another Split View to go to instead. */
  private fillPane(pane: string, p: Suggestion): void {
    if (p.kind === 'group') {
      const group = groupsOf(M.activeSpace(this.state)).find((g) => g.id === p.target)
      this.closeOverlay()
      if (group) this.setState(M.selectView(this.state, group.focus))
      return
    }
    let next = this.state
    let view = p.target
    if (p.kind !== 'app' && p.kind !== 'tab') {
      const url = M.normalizeUrl(p.target)
      // It opens with the login of the page beside it; a site searched with Tab may bring that of its own app.
      const appId = p.kind === 'search' && p.appId && M.loginApp(this.state, p.appId) ? p.appId : this.loginForNewTab()
      if (!M.isWebUrl(url) || !appId) return
      const added = M.addTab(next, { appId, url, select: false })
      next = added.state
      view = added.id
    }
    next = Split.fillPane(next, pane, view)
    if (!groupOf(M.activeSpace(next), view)) return
    this.setState(next)
    this.closeOverlay()
  }

  /** Name a folder right in the sidebar (a new one, or from its menu). */
  private nameFolder(id: string): void {
    this.naming = id
    this.sendRuntime()
    const ui = this.floating && this.floatView ? this.floatView.webContents : this.win.webContents
    ui.focus()
  }

  /** Switch to a view, changing space if it lives in another one. */
  /**
   * Leave the Orbit screen: the renderer plays the launch, then the page grows into place.
   * Call before selecting the view.
   */
  leaveHome(): void {
    if (!this.home) return
    this.home = false
    this.launching = true
    this.win.setBackgroundColor(M.windowColor(this.state))
    this.scheduleRuntime()
    clearTimeout(this.launchTimer)
    this.launchTimer = setTimeout(() => {
      this.launching = false
      if (this.disposed) return
      this.intro = 0
      this.show()
      const start = Date.now()
      clearInterval(this.introTimer)
      this.introTimer = setInterval(() => {
        const t = Math.min(1, (Date.now() - start) / INTRO_MS)
        this.intro = t >= 1 ? undefined : t
        if (this.disposed) return clearInterval(this.introTimer)
        this.layout()
        if (t >= 1) clearInterval(this.introTimer)
      }, 16)
    }, LAUNCH_MS)
  }

  goToView(viewId: string): void {
    this.leaveHome()
    let s = this.state
    if (!M.viewsInSpace(s, M.activeSpace(s)).includes(viewId)) {
      const home = s.spaces.find((sp) => sp.appIds.includes(viewId) || sp.tabIds.includes(viewId))
      if (home) s = M.selectSpace(s, home.id)
    }
    this.setState(M.selectView(s, viewId))
  }

  /** Open a URL in the current view, keeping its login. */
  private navigate(input: string): void {
    const page = M.internalPage(input)
    if (page) return this.openSettings(page)
    const url = M.normalizeUrl(input)
    if (!M.isWebUrl(url)) return
    if (this.home) {
      // ⌘L on the Orbit screen: open the space's app and go there with its login.
      const target = M.currentView(this.state)
      if (!target) return
      this.leaveHome()
      this.setState(M.selectView(this.state, target))
      this.go(this.ensureView(target)?.webContents, url)
      return
    }
    const id = this.activeViewId()
    // The settings tab is not a web page: a URL typed there opens as a new tab instead.
    if (id && this.internal.has(id)) {
      const login = this.loginForNewTab()
      if (login) this.openIn(url, { kind: 'app', appId: login })
      return
    }
    this.go(this.currentWebContents(), url)
  }

  // ---------- menus ----------

  private sidebarMenu(target: 'app' | 'tab' | 'space' | 'folder', id: string): void {
    const s = this.state
    const items: MenuItemConstructorOptions[] = []
    // Beside the page you are in.
    const beside: MenuItemConstructorOptions = {
      label: 'Split View で開く',
      enabled: !this.home && Split.joinViews(s, id, M.currentView(s) ?? '', Split.currentPanes(s).length) !== s && !this.isVisible(id),
      click: () => this.run({ type: 'join', view: id, target: M.currentView(this.state) ?? '', index: Split.currentPanes(this.state).length }),
    }
    if (target === 'folder') {
      if (!foldersOf(M.activeSpace(s)).some((f) => f.id === id)) return
      items.push(
        { label: '名前を変える', click: () => this.nameFolder(id) },
        { label: 'フォルダを解除', click: () => this.setState(Split.dissolveFolder(this.state, id)) },
      )
    } else if (target === 'app' && s.apps[id]) {
      const app = s.apps[id]
      const fav = s.favoriteIds.includes(id)
      items.push(
        { label: 'ホームに戻る', click: () => this.loadHome(id) },
        { label: 'アプリを編集…', click: () => this.openOverlay({ kind: 'editApp', appId: id }) },
        { label: fav ? 'お気に入りから外す' : 'お気に入りにする', click: () => this.run({ type: 'setFavorite', appId: id, favorite: !fav }) },
        beside,
        { label: '通知をミュート', type: 'checkbox', checked: !!app.muted, click: () => this.setState(M.updateApp(this.state, id, { muted: !app.muted })) },
        { label: 'URL をコピー', click: () => copyText(this.info.get(id)?.url ?? app.url) },
        ...this.sendMenu(this.info.get(id)?.url ?? app.url, this.info.get(id)?.title ?? app.name, id),
        { type: 'separator' },
        {
          label: 'アプリを削除',
          click: () => this.replaceState(M.removeApp(this.state, id)),
        },
      )
    } else if (target === 'tab' && s.tabs[id]) {
      const tab = s.tabs[id]
      items.push(
        { label: M.internalPage(tab.url) ? 'Orbit の設定' : `${M.loginApp(s, tab.appId)?.name ?? ''} のログインで開いています`, enabled: false },
        { label: 'URL をコピー', click: () => copyText(this.info.get(id)?.url ?? tab.url) },
        ...this.sendMenu(this.info.get(id)?.url ?? tab.url, this.info.get(id)?.title ?? tab.title, tab.appId || undefined),
        beside,
        { type: 'separator' },
        { label: 'タブを閉じる', click: () => this.run({ type: 'closeTab', tabId: id }) },
      )
    } else if (target === 'space') {
      const space = s.spaces.find((x) => x.id === id)
      if (!space) return
      items.push(
        { label: 'アプリを追加…', click: () => this.openOverlay({ kind: 'addApp', spaceId: id, favorite: false }) },
        { label: 'スペースを編集…', click: () => this.openOverlay({ kind: 'editSpace', spaceId: id }) },
        { label: 'スペースを追加…', click: () => this.openOverlay({ kind: 'addSpace' }) },
        { type: 'separator' },
        {
          label: 'スペースを削除',
          enabled: s.spaces.length > 1,
          click: () => this.replaceState(M.removeSpace(this.state, id)),
        },
      )
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: this.win })
  }

  /** The focused page, when it is a web page: what the site controls act on. */
  private siteTarget(): { wc: WebContents; appId: string; partition: string; url: string; origin: string; host: string } | undefined {
    const id = this.activeViewId()
    const wc = id ? this.views.get(id)?.webContents : undefined
    const appId = id ? M.appIdOfView(this.state, id) : undefined
    if (!wc || wc.isDestroyed() || !appId) return undefined
    const url = wc.getURL()
    try {
      const u = new URL(url)
      if (!/^https?:$/.test(u.protocol)) return undefined
      return { wc, appId, partition: M.partitionOf(appId), url, origin: u.origin, host: u.host }
    } catch {
      return undefined
    }
  }

  private siteInfo(): SiteInfo | undefined {
    const t = this.siteTarget()
    if (!t) return undefined
    const media = grantedFor(t.partition, t.url)
    return {
      origin: t.origin,
      host: t.host,
      secure: t.url.startsWith('https:'),
      zoom: Math.round(t.wc.getZoomFactor() * 100),
      camera: media.includes('camera'),
      microphone: media.includes('microphone'),
      mediaAllowed: canGrant(t.url),
    }
  }

  /** Forget the focused site's cookies and data in its app. It signs you out there, so ask first. */
  private clearSiteData(): void {
    const t = this.siteTarget()
    if (!t) return
    const { wc, appId, partition, url, origin, host } = t
    void dialog
      .showMessageBox(this.win, {
        type: 'warning',
        buttons: ['消す', 'キャンセル'],
        defaultId: 1,
        cancelId: 1,
        message: `${host} のデータを消しますか？`,
        detail: `${M.loginApp(this.state, appId)?.name ?? 'このアプリ'} で保存された ${host} の Cookie とサイトデータを消します。このサイトからはログアウトします。`,
      })
      .then(async ({ response }) => {
        if (response !== 0 || wc.isDestroyed()) return
        const ses = session.fromPartition(partition)
        await ses.clearStorageData({ origin })
        // Cookies for a parent domain (.example.com) are sent to this site too but are not under its origin.
        const bare = new URL(origin).hostname
        for (const c of await ses.cookies.get({})) {
          const d = (c.domain ?? '').replace(/^\./, '')
          if (!d || (bare !== d && !bare.endsWith(`.${d}`))) continue
          const scheme = c.secure ? 'https' : 'http'
          await ses.cookies.remove(`${scheme}://${d}${c.path ?? '/'}`, c.name).catch(() => {})
        }
        revokeFor(partition, url)
        wc.reload()
        this.refreshRuntime()
      })
  }

  /** Extra right-click items from features such as extensions. */
  pageMenuExtras: ((wc: WebContents, params: Electron.ContextMenuParams) => (MenuItemConstructorOptions | Electron.MenuItem)[])[] = []

  private pageMenu(viewId: string, wc: WebContents, params: Electron.ContextMenuParams): void {
    const items: (MenuItemConstructorOptions | Electron.MenuItem)[] = []
    const appId = M.appIdOfView(this.state, viewId)
    if (params.linkURL) {
      items.push(
        { label: '新しいタブで開く', click: () => appId && this.openTab(appId, params.linkURL, true, { opener: viewId }) },
        { label: 'Peek で開く（Shift+クリック）', click: () => appId && this.openPeek(params.linkURL, appId) },
        { label: 'リンクをコピー', click: () => copyText(params.linkURL) },
        { type: 'separator' },
      )
    }
    if (params.isEditable) {
      items.push({ role: 'cut', label: '切り取り' }, { role: 'copy', label: 'コピー' }, { role: 'paste', label: '貼り付け' }, { type: 'separator' })
    } else if (params.selectionText) {
      items.push({ role: 'copy', label: 'コピー' }, { type: 'separator' })
    }
    items.push(
      { label: '戻る', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: '進む', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: '再読み込み', click: () => wc.reload() },
    )
    for (const extra of this.pageMenuExtras) {
      const more = extra(wc, params)
      if (more.length) items.push({ type: 'separator' }, ...more)
    }
    items.push({ type: 'separator' }, { label: '検証', click: () => wc.inspectElement(params.x, params.y) })
    Menu.buildFromTemplate(items).popup({ window: this.win })
  }
}
