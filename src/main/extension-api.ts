// The Chrome APIs extensions use, for one app's session. electron-chrome-extensions provides the routing and most of
// the plain calls; what it lacks or gets wrong for Orbit (real windows, tabs that open and switch, the side panel,
// sign-in windows, downloads, shortcuts, install events) is answered here instead, by taking over its handlers.
// The extension's side of these calls is src/preload/extension.ts.
import { BrowserWindow, WebContentsView, app, screen, shell } from 'electron'
import type { DownloadItem, Extension, Input, Menu, Session, WebContents } from 'electron'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, join, normalize as normalizePath, sep } from 'node:path'
import type { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { decideOpen } from '../shared/logic'
import { extensionOf, isInstalledExtensionPage, matchesShortcut, parseShortcut, patternCovers, patternIncludes, sameShortcut, type LoadReason } from '../shared/extensions'
import * as M from '../shared/model'
import type { Orbit } from './orbit'

// ---------- the parts of the library used here (it does not export their types) ----------

interface Caller {
  type: 'frame' | 'service-worker'
  sender: WebContents
  extension: Extension
}
interface TabDetails {
  id: number
  url: string
  active: boolean
  windowId: number
  [key: string]: unknown
}
interface Popup {
  extensionId: string
  browserWindow?: BrowserWindow
  hidden: boolean
  setSize(s: { width?: number; height?: number }): void
  updatePosition(): void
  show(): void
  whenReady(): Promise<void>
  isDestroyed(): boolean
  destroy(): void
}
interface ActionClick {
  eventType: string
  extensionId: string
  tabId: number
  alignment?: string
  anchorRect: Electron.Rectangle
}
interface Library {
  ctx: {
    router: {
      listeners: Map<string, { type: string; extensionId: string; host?: WebContents }[]>
      handlers: Map<string, { callback: (e: Caller, ...args: any[]) => unknown }>
      filterListeners(keep: (l: { type: string; extensionId: string; host?: WebContents }) => boolean): void
      handle(name: string, fn: (e: Caller, ...args: any[]) => unknown, opts?: { allowRemote?: boolean; extensionContext?: boolean; permission?: string }): void
      sendEvent(extensionId: string | undefined, name: string, ...args: unknown[]): void
      broadcastEvent(name: string, ...args: unknown[]): void
    }
    store: {
      tabs: Set<WebContents>
      windows: Set<BrowserWindow>
      tabToWindow: WeakMap<WebContents, BrowserWindow>
      tabDetailsCache: Map<number, TabDetails>
      getTabById(id: number): WebContents | undefined
      getWindowById(id: number): BrowserWindow | undefined
      getLastFocusedWindow(): BrowserWindow | null | undefined
      getActiveTabFromWindow(w: BrowserWindow): WebContents | undefined
      on(name: string, fn: (...a: any[]) => void): void
    }
  }
  api: {
    browserAction: { getState(): { activeTabId?: number; actions: { id: string; tabs: Record<string, object> }[] }; activate(e: Caller, d: ActionClick): void; activateClick(d: ActionClick): void }
    contextMenus: { menus: Map<string, Map<string, object>>; onClicked(extensionId: string, itemId: string, wc: WebContents, params?: unknown): void }
    tabs: { onActivated(id: number): void; getTabDetails(t: WebContents): TabDetails; query(e: Caller, q: object): TabDetails[] }
    windows: { createWindowDetails(w: BrowserWindow): Record<string, unknown> }
  }
}

const SEARCH = 'https://www.google.com/search?q='
const NEW_TAB = 'https://www.google.com/'
/** After an extension loads without you having asked for it here, how long it may not open anything by itself. */
const QUIET_MS = 15000

/** Shown while an extension's page is not loaded yet: the address it is on its way to. */
const pendingUrl = new WeakMap<WebContents, string>()

export interface ExtensionHost {
  orbit(): Orbit | undefined
  /** Which app's login this session is. */
  appId: string
  /** Permissions you gave an extension later, when it asked (kept for the next start). */
  grants: { get(id: string): Granted | undefined; set(id: string, g: Granted): void }
  ask(e: Extension, wanted: string[]): Promise<boolean>
}

export interface Granted {
  permissions: string[]
  origins: string[]
}

interface Cookie {
  domain: string
  path: string
  secure: boolean
}

/** Downloads an extension's request already took: one request, one file. */
const taken = new WeakSet<DownloadItem>()
/** What kind of view an extension's page is in, for chrome.extension.getViews. */
const viewTypes = new WeakMap<WebContents, 'popup' | 'side_panel'>()
export const viewTypeOf = (wc: WebContents): string => viewTypes.get(wc) ?? 'tab'

export class ExtensionApi {
  private readonly lib: Library
  /** Windows the extensions opened themselves; the only ones they may move or close. */
  private readonly windows = new Set<BrowserWindow>()
  private readonly panels = new Map<string, { path?: string; enabled: boolean; onClick: boolean; tabs: Map<number, { path?: string; enabled?: boolean }> }>()
  private panel: { extensionId: string; view: WebContentsView; url: string } | undefined
  /** Install, update and start events not yet told to the extension's background script. */
  private readonly pending = new Map<string, [string, object?][]>()
  private readonly quietUntil = new Map<string, number>()
  /** An extension you just added here may bring up its welcome page wherever you are. */
  private readonly welcomeUntil = new Map<string, number>()
  private readonly items = new Map<number, { item: DownloadItem; extensionId: string; id: number; url: string; startTime: string }>()
  private nextDownload = 1
  private readonly starting = new Map<string, Promise<number>>()
  private popupClosed = { id: '', at: 0 }
  /** Sign-in windows (identity). */
  private readonly signIns = new Set<BrowserWindow>()
  /** activeTab: the pages you used an extension on, by pressing its button, shortcut or menu item. */
  private readonly used = new Map<string, Map<number, string>>()
  private readonly injected = new Injected()

  constructor(private readonly session: Session, ext: ElectronChromeExtensions, private readonly host: ExtensionHost) {
    this.lib = ext as unknown as Library
    const { store } = this.lib.ctx
    const lastFocused = store.getLastFocusedWindow.bind(store)
    // After an extension's window closes, nothing counts as focused until you click: Orbit's window does then.
    store.getLastFocusedWindow = () => lastFocused() ?? this.main()
    // The library forgets a window whose last known tab closed; Orbit's window stays.
    store.on('tab-removed', () => {
      const w = this.main()
      if (w) store.windows.add(w)
    })
    ext.on('browser-action-popup-created', (p: unknown) => this.fixPopup(p as Popup))
    this.guardEvents()
    this.guardLibrary()
    const { contextMenus } = this.lib.api
    const chosen = contextMenus.onClicked.bind(contextMenus)
    contextMenus.onClicked = (id, itemId, wc, params) => {
      this.use(id, wc)
      chosen(id, itemId, wc, params)
    }
    this.provideTabs()
    this.provideWindows()
    this.provideAction()
    this.providePanel()
    this.provideDownloads()
    this.providePermissions()
    this.provideScripting()
    this.provideRest()
  }

  // ---------- what an extension may see ----------

  /** You used an extension on this page: with "activeTab" it may work in it until the page leaves its site. */
  private use(id: string, wc: WebContents | undefined): void {
    const ext = this.session.extensions.getExtension(id)
    if (!wc || !ext?.manifest.permissions?.includes('activeTab') || !M.isWebUrl(pageOf(wc))) return
    let pages = this.used.get(id)
    if (!pages) this.used.set(id, (pages = new Map()))
    const origin = new URL(pageOf(wc)).origin
    if (pages.get(wc.id) === origin) return
    pages.set(wc.id, origin)
    const moved = () => {
      const now = pageOf(wc)
      if (URL.canParse(now) && new URL(now).origin === origin) return
      wc.off('did-navigate', moved)
      if (pages.get(wc.id) === origin) pages.delete(wc.id)
    }
    wc.on('did-navigate', moved)
    wc.once('destroyed', () => pages.delete(wc.id))
  }

  private granted(e: Extension): Granted {
    const m = e.manifest
    const later = this.host.grants.get(e.id)
    const may = this.optional(e)
    return {
      permissions: [...(m.permissions ?? []), ...(later?.permissions ?? []).filter((p) => may.permissions.includes(p))],
      origins: [...(m.host_permissions ?? []), ...(later?.origins ?? []).filter((o) => may.origins.some((p) => patternIncludes(p, o)))],
    }
  }

  /** What an extension's present version may ask for later. */
  private optional(e: Extension): Granted {
    const { optional_permissions = [], optional_host_permissions = [] } = e.manifest
    return { permissions: optional_permissions, origins: [...optional_host_permissions, ...optional_permissions] }
  }

  private usedOn(e: Extension, wc: WebContents): boolean {
    const origin = this.used.get(e.id)?.get(wc.id)
    const now = pageOf(wc)
    return !!origin && URL.canParse(now) && new URL(now).origin === origin
  }

  /** Whether an extension may work in this page. */
  private mayUse(e: Extension, wc: WebContents, url = pageOf(wc)): boolean {
    const used = this.used.get(e.id)?.get(wc.id)
    return (!!used && URL.canParse(url) && new URL(url).origin === used) || this.granted(e).origins.some((p) => patternCovers(p, url))
  }

  /** Whether an extension may know which page this is. */
  private maySee(e: Extension, wc: WebContents | undefined, url?: string): boolean {
    if (this.granted(e).permissions.includes('tabs')) return true
    if (!wc || wc.isDestroyed()) return false
    // Both the page there and the one it is going to, which the details may already tell of.
    return [pageOf(wc), url ?? ''].every((u) => !u || u === 'about:blank' || extensionOf(u) === e.id || this.mayUse(e, wc, u))
  }

  private shown<T extends object>(e: Extension, d: T, id = (d as unknown as TabDetails).id): T {
    const { url, pendingUrl } = d as { url?: string; pendingUrl?: string }
    if (this.maySee(e, this.lib.ctx.store.getTabById(id), pendingUrl ?? url)) return d
    const { url: _u, title: _t, favIconUrl: _f, pendingUrl: _p, ...rest } = d as Record<string, unknown>
    return rest as T
  }

  /** The library tells every extension everything about a tab; each is told what it may know. */
  private guardEvents(): void {
    const { router } = this.lib.ctx
    const send = router.sendEvent.bind(router)
    // Where a tab's details are among the arguments, and a change to them.
    const at: Record<string, number[]> = { 'tabs.onCreated': [0], 'tabs.onUpdated': [1, 2], 'browserAction.onClicked': [0], 'contextMenus.onClicked': [1], 'commands.onCommand': [1] }
    router.sendEvent = (target, name, ...args) => {
      // A page that listened and then went elsewhere is still on the library's list.
      router.filterListeners((l) => l.type !== 'frame' || (!!l.host && !l.host.isDestroyed() && extensionOf(pageOf(l.host)) === l.extensionId))
      const places = at[name]
      const withTabs = name === 'windows.onCreated' || name === 'windows.onBoundsChanged'
      const permission = /^(webNavigation|cookies)\./.exec(name)?.[1]
      if (!places && !withTabs && !permission) return send(target, name, ...args)
      const all = target ? [this.session.extensions.getExtension(target)] : this.session.extensions.getAllExtensions()
      for (const e of all) {
        if (!e || (permission && !this.granted(e).permissions.includes(permission))) continue
        if (permission === 'cookies' && !this.mayReadCookie(e, (args[0] as { cookie: Cookie }).cookie)) continue
        const own = args.map((a, i) => {
          if (!a || typeof a !== 'object') return a
          if (withTabs) return { ...a, tabs: (a as { tabs?: TabDetails[] }).tabs?.map((t) => this.shown(e, t)) }
          return places?.includes(i) ? this.shown(e, a, name === 'tabs.onUpdated' ? (args[0] as number) : undefined) : a
        })
        if (name === 'tabs.onUpdated' && !Object.keys(own[1] as object).length) continue
        send(e.id, name, ...own)
      }
    }
  }

  /** Answer a call only for extensions with this permission, asked for in the manifest or given later. */
  private withPermission(permission: string, name: string, fn: (e: Caller, ...args: any[]) => unknown): void {
    this.lib.ctx.router.handle(name, (e, ...args) => {
      if (!this.granted(e.extension).permissions.includes(permission)) throw new Error(`${name} needs the "${permission}" permission`)
      return fn(e, ...args)
    })
  }

  // ---------- chrome.cookies and chrome.webNavigation: the library answers, whoever asks ----------

  private mayReadCookie(e: Extension, c: Cookie): boolean {
    const site = `${c.domain.replace(/^\./, '')}/`
    return [`https://${site}`, ...(c.secure ? [] : [`http://${site}`])].some((url) => this.hasSite(e, url))
  }

  private hasSite(e: Extension, url: string): boolean {
    if (this.granted(e).origins.some((p) => patternCovers(p, url))) return true
    return URL.canParse(url) && [...(this.used.get(e.id)?.values() ?? [])].includes(new URL(url).origin)
  }

  private guardLibrary(): void {
    const { router } = this.lib.ctx
    for (const [name, { callback }] of [...router.handlers]) {
      if (name.startsWith('webNavigation.')) this.withPermission('webNavigation', name, callback)
      else if (name === 'cookies.getAll')
        this.withPermission('cookies', name, async (e, d) => ((await callback(e, d ?? {})) as Cookie[]).filter((c) => this.mayReadCookie(e.extension, c)))
      else if (name === 'cookies.getAllCookieStores') this.withPermission('cookies', name, callback)
      else if (name.startsWith('cookies.'))
        this.withPermission('cookies', name, (e, d: { url: string }) => {
          if (!this.hasSite(e.extension, d?.url)) throw new Error(`No host permissions for cookies at url: "${d?.url}".`)
          return callback(e, d)
        })
    }
  }

  // ---------- chrome.permissions ----------

  private providePermissions(): void {
    const { router } = this.lib.ctx
    const has = (e: Extension, p: Partial<Granted>): boolean => {
      const g = this.granted(e)
      return (p.permissions ?? []).every((x) => g.permissions.includes(x)) && (p.origins ?? []).every((o) => g.origins.some((x) => patternIncludes(x, o)))
    }
    router.handle('permissions.contains', (e, p: Partial<Granted> = {}) => has(e.extension, p))
    router.handle('permissions.getAll', (e) => this.granted(e.extension))
    router.handle('permissions.request', async (e, p: Partial<Granted> = {}, pressed = false) => {
      const x = e.extension
      if (has(x, p)) return true
      const may = this.optional(x)
      if (!(p.permissions ?? []).every((q) => may.permissions.includes(q) || x.manifest.permissions?.includes(q)) || !(p.origins ?? []).every((o) => [...may.origins, ...(x.manifest.host_permissions ?? [])].some((q: string) => patternIncludes(q, o))))
        throw new Error('Only permissions specified in the manifest may be requested.')
      // Every app's worker may ask the same as it starts; one that you did not just use, or whose window is closed, does not get to.
      if ((this.quiet(e) && !pressed) || !this.main()) return false
      if (!(await this.host.ask(x, [...(p.permissions ?? []), ...(p.origins ?? [])]))) return false
      const before = this.host.grants.get(x.id)
      const added = { permissions: p.permissions ?? [], origins: p.origins ?? [] }
      this.host.grants.set(x.id, { permissions: [...new Set([...(before?.permissions ?? []), ...added.permissions])], origins: [...new Set([...(before?.origins ?? []), ...added.origins])] })
      router.sendEvent(x.id, 'permissions.onAdded', added)
      return true
    })
    router.handle('permissions.remove', (e, p: Partial<Granted> = {}) => {
      const m = e.extension.manifest
      if ((p.permissions ?? []).some((q) => m.permissions?.includes(q)) || (p.origins ?? []).some((o) => m.host_permissions?.includes(o))) throw new Error('You cannot remove required permissions.')
      const before = this.host.grants.get(e.extension.id)
      if (before)
        this.host.grants.set(e.extension.id, { permissions: before.permissions.filter((q) => !p.permissions?.includes(q)), origins: before.origins.filter((o) => !p.origins?.some((q) => patternIncludes(q, o))) })
      router.sendEvent(e.extension.id, 'permissions.onRemoved', { permissions: p.permissions ?? [], origins: p.origins ?? [] })
      return true
    })
  }

  // ---------- chrome.scripting, for pages Electron itself refuses ----------

  /**
   * Electron knows only the sites in the manifest: "activeTab" and sites you allowed later give nothing there.
   * For those pages the scripts run from here, in a world of their own with the messaging part of chrome.runtime.
   */
  private provideScripting(): void {
    const page = async (e: Caller, target: { tabId: number; frameIds?: number[]; documentIds?: string[] }): Promise<WebContents> => {
      // Only the page itself can be reached from here, not the frames in it.
      if (target?.documentIds || target?.frameIds?.some((f) => f !== 0)) throw new Error('Cannot access contents of the frame.')
      const wc = this.tab(target?.tabId, e)
      // Electron holds a script back until the page has loaded, which may be another page than now: so wait first.
      if (wc.isLoadingMainFrame()) await new Promise<void>((r) => { wc.once('did-stop-loading', r); wc.once('destroyed', () => r()) })
      if (wc.isDestroyed()) throw new Error('The tab was closed.')
      if (!this.mayUse(e.extension, wc)) throw new Error('Cannot access contents of the page. Extension manifest must request permission to access the respective host.')
      return wc
    }
    const read = (e: Caller, file: string): string => {
      const root = realpathSync(e.extension.path)
      const path = realpathSync(join(root, file))
      if (!path.startsWith(root + sep)) throw new Error(`Could not load file: '${file}'.`)
      return readFileSync(path, 'utf8')
    }
    this.withPermission('scripting', 'orbit.executeScript', async (e, d: { target: { tabId: number; frameIds?: number[]; allFrames?: boolean }; files?: string[]; func?: string; args?: unknown[]; world?: string }) => {
      const wc = await page(e, d.target)
      const codes = d.files ? d.files.map((f) => read(e, f)) : [`(${d.func})(...${JSON.stringify(d.args ?? [])})`]
      // Asked again before each one: the page may have changed, and the permission with it.
      const again = () => page(e, d.target).then(() => {})
      let result: unknown
      if (d.world === 'MAIN') {
        const frame = wc.mainFrame
        for (const code of codes) {
          await again()
          if (wc.mainFrame.frameToken !== frame.frameToken) throw new Error('The page changed.')
          result = await frame.executeJavaScript(code)
        }
      } else result = await this.injected.run(wc, e.extension, codes, again, (msg, sender) => this.deliver(e.extension.id, msg, sender))
      return [{ frameId: 0, documentId: '', result: result ?? null }]
    })
    const sheets = new WeakMap<WebContents, Map<string, string>>()
    this.withPermission('scripting', 'orbit.insertCSS', async (e, d: { target: { tabId: number }; css?: string; files?: string[]; origin?: string }) => {
      const wc = await page(e, d.target)
      for (const css of d.files ? d.files.map((f) => read(e, f)) : [d.css ?? '']) {
        await page(e, d.target)
        const key = await wc.insertCSS(css, { cssOrigin: d.origin === 'USER' ? 'user' : 'author' })
        if (!sheets.has(wc)) sheets.set(wc, new Map())
        sheets.get(wc)!.set(e.extension.id + css, key)
      }
    })
    this.withPermission('scripting', 'orbit.removeCSS', async (e, d: { target: { tabId: number }; css?: string; files?: string[] }) => {
      const wc = await page(e, d.target)
      for (const css of d.files ? d.files.map((f) => read(e, f)) : [d.css ?? '']) {
        const key = sheets.get(wc)?.get(e.extension.id + css)
        if (key) await wc.removeInsertedCSS(key)
      }
    })
    this.lib.ctx.router.handle('orbit.sendToTab', (e, tabId: number, msg: unknown) => this.injected.send(this.tab(tabId, e), e.extension.id, msg))
    this.lib.ctx.router.handle('orbit.reply', (e, id: number, answered: boolean, value: unknown) => {
      const a = this.answers.get(id)
      if (a?.extensionId === e.extension.id) a.reply(answered, value, e.type === 'frame' ? e.sender : undefined)
    })
  }

  private readonly answers = new Map<number, { extensionId: string; reply(answered: boolean, value: unknown, from?: WebContents): void }>()
  private nextAnswer = 1

  /** A message from a script run in a page, to the extension's own pages and worker: the first answer counts. */
  private deliver(extensionId: string, msg: unknown, wc: WebContents): Promise<unknown> {
    const e = this.session.extensions.getExtension(extensionId)
    if (!e) return Promise.reject(new Error('Extension context invalidated.'))
    return new Promise((done) => {
      const id = this.nextAnswer++
      const end = (value?: unknown) => {
        clearTimeout(timer)
        this.answers.delete(id)
        done(value)
      }
      const timer = setTimeout(end, 5 * 60_000)
      const name = 'orbit.message'
      // Who still has to say something: pages by their contents, the worker as undefined.
      const left = new Set((this.lib.ctx.router.listeners.get(name) ?? []).filter((l) => l.extensionId === extensionId && (l.type !== 'frame' || (!!l.host && !l.host.isDestroyed() && extensionOf(pageOf(l.host)) === extensionId))).map((l) => (l.type === 'frame' ? l.host : undefined)))
      const silent = (who?: WebContents) => {
        left.delete(who)
        if (!left.size) end()
      }
      this.answers.set(id, {
        extensionId,
        reply: (answered, value, from) => {
          if (answered) return end(value)
          // Nobody there wants to answer; its other pages, or its worker, still may.
          silent(from)
        },
      })
      const url = pageOf(wc)
      if (!left.size) return end()
      // A popup may close before it answers.
      for (const h of left) h?.once('destroyed', () => silent(h))
      this.lib.ctx.router.sendEvent(extensionId, name, id, msg, { id: extensionId, url, origin: new URL(url).origin, frameId: 0, tab: this.shown(e, { ...this.lib.api.tabs.getTabDetails(wc) }) })
    })
  }

  // ---------- tabs being tracked ----------

  /**
   * Track a page as a tab. The library makes every new tab the active one, so one opened in the background
   * took over what the extension thinks you are looking at; only being selected in Orbit does that.
   */
  track(ext: ElectronChromeExtensions, wc: WebContents, win: BrowserWindow): void {
    const { tabs } = this.lib.api
    const activated = tabs.onActivated
    tabs.onActivated = () => {}
    try {
      ext.addTab(wc, win)
    } finally {
      tabs.onActivated = activated
    }
  }

  /** Fill in what the library leaves out of a tab's details. */
  static details(d: TabDetails, wc: WebContents): void {
    const going = pendingUrl.get(wc)
    if (going && !d.url) {
      d.pendingUrl = going
      d.status = 'loading'
    }
    d.highlighted = d.active
    d.selected = d.active
  }

  // ---------- loading ----------

  /** An extension was loaded into this session. `chosen`: you added it here, just now. */
  loaded(id: string, reason: LoadReason, previousVersion: string | undefined, chosen: boolean): void {
    if (reason === 'startup') this.pending.set(id, [['onStartup']])
    else this.pending.set(id, [['onInstalled', reason === 'update' ? { reason, previousVersion } : { reason }]])
    if (chosen) this.welcomeUntil.set(id, Date.now() + QUIET_MS)
    else this.quietUntil.set(id, Date.now() + QUIET_MS)
  }

  /** Called when the background script has been told what happened. */
  onTold: (id: string) => void = () => {}

  unloaded(id: string): void {
    this.pending.delete(id)
    this.panels.delete(id)
    this.used.delete(id)
    this.injected.forget(id)
    if (this.panel?.extensionId === id) this.closePanel()
    for (const w of [...this.windows]) if (!w.isDestroyed() && w.webContents.getURL().startsWith(`chrome-extension://${id}/`)) w.destroy()
  }

  dispose(): void {
    this.closePanel()
    for (const w of [...this.windows, ...this.signIns]) if (!w.isDestroyed()) w.destroy()
  }

  /** Every login loads every extension: only the one you added it in shows its welcome page. */
  private quiet(e: Caller): boolean {
    return (this.quietUntil.get(e.extension.id) ?? 0) > Date.now()
  }

  // ---------- opening ----------

  private main(): BrowserWindow | undefined {
    const o = this.host.orbit()
    // An app you removed while Orbit runs: its extensions have no window any more.
    return o && !o.win.isDestroyed() && M.loginApp(o.state, this.host.appId) ? o.win : undefined
  }

  private installed = (id: string): boolean => !!this.session.extensions.getExtension(id)

  private allowed(url: string): boolean {
    return M.isWebUrl(url) || isInstalledExtensionPage(url, this.installed)
  }

  /** An address an extension gave, relative to its own pages; web pages and extension pages only. */
  private resolve(e: Caller, input: string): string {
    const url = URL.canParse(input, e.extension.url) ? new URL(input, e.extension.url).href : ''
    if (url !== 'about:blank' && !this.allowed(url)) throw new Error(`Cannot open "${input}"`)
    return url
  }

  /** Whether this app is what you are looking at (or one of its extension windows is). */
  private inFront(extensionId: string): boolean {
    const o = this.host.orbit()
    if (!o) return false
    if ((this.welcomeUntil.get(extensionId) ?? 0) > Date.now()) return true
    const id = o.activeViewId()
    if (id && M.appIdOfView(o.state, id) === this.host.appId) return true
    return BrowserWindow.getFocusedWindow()?.webContents.session === this.session
  }

  /** Open a page as a tab in Orbit. From an app you are not looking at, it opens there without taking you to it. */
  openTab(extensionId: string, url: string, active = true): WebContents {
    const o = this.host.orbit()
    if (!o || !this.main()) throw new Error('No current window')
    if (!this.allowed(url)) throw new Error(`Cannot open "${url}"`)
    const front = this.inFront(extensionId)
    const id = o.openTab(this.host.appId, url, active && front, {
      extensionPage: !M.isWebUrl(url),
      spaceId: front ? undefined : M.spaceOfView(o.state, this.host.appId),
    })
    const wc = id ? o.viewOf(id)?.webContents : undefined
    if (!wc) throw new Error('Could not open the tab')
    pendingUrl.set(wc, url)
    wc.once('did-navigate', () => pendingUrl.delete(wc))
    // Made before the address was known; without details the library reports no changes of a tab.
    this.lib.ctx.store.tabDetailsCache.delete(wc.id)
    this.lib.api.tabs.getTabDetails(wc)
    return wc
  }

  /** The library's own menus ("Options", the extension's name) open tabs through this. */
  createTab(details: { url?: string; active?: boolean }): [WebContents, BrowserWindow] {
    const url = details.url ?? NEW_TAB
    return [this.openTab(new URL(url).hostname, url, details.active !== false), this.main()!]
  }

  /** Send a page somewhere, through Orbit: one still waiting for its first page starts with this one. */
  private go(wc: WebContents, url: string): void {
    const o = this.host.orbit()
    if (o) o.go(wc, url)
    else load(wc, url)
  }

  activate(wc: WebContents): void {
    const o = this.host.orbit()
    const id = o?.viewIdOf(wc)
    if (id) return o!.goToView(id)
    const w = this.lib.ctx.store.tabToWindow.get(wc)
    if (w && !w.isDestroyed()) w.focus()
  }

  /** A real window of an extension: sign-in, unlock, "open in a window". */
  private createWindow(extensionId: string, d: { url?: string; width?: number; height?: number; left?: number; top?: number; focused?: boolean; state?: string }): BrowserWindow {
    const main = this.main()
    if (!main) throw new Error('No current window')
    const size = { width: clamp(d.width ?? 500, 120, 4000), height: clamp(d.height ?? 640, 80, 4000) }
    const near = main.getBounds()
    let at = typeof d.left === 'number' && typeof d.top === 'number' ? { x: Math.round(d.left), y: Math.round(d.top) } : undefined
    // A position outside every screen (worked out for another browser's window) would open it where nobody sees it.
    if (at && !screen.getAllDisplays().some(({ workArea: a }) => at!.x + 60 > a.x && at!.x < a.x + a.width - 60 && at!.y >= a.y - 10 && at!.y < a.y + a.height - 40)) at = undefined
    at ??= { x: Math.round(near.x + (near.width - size.width) / 2), y: Math.round(near.y + Math.max(40, (near.height - size.height) / 3)) }
    const w = new BrowserWindow({
      ...size, ...at, show: false, autoHideMenuBar: true, backgroundColor: '#ffffff',
      webPreferences: { session: this.session, sandbox: true, contextIsolation: true, preload: join(__dirname, '../preload/web.js') },
    })
    this.adopt(extensionId, w)
    if (d.state === 'minimized') w.minimize()
    else if (d.focused === false) w.showInactive()
    else w.show()
    if (d.state === 'maximized') w.maximize()
    if (d.state === 'fullscreen') w.setFullScreen(true)
    if (d.url) {
      pendingUrl.set(w.webContents, d.url)
      w.webContents.once('did-navigate', () => pendingUrl.delete(w.webContents))
      load(w.webContents, d.url)
    }
    return w
  }

  /** Count a window as the extensions' own, with its page as its one tab. */
  private adopt(extensionId: string, w: BrowserWindow): void {
    this.windows.add(w)
    w.once('closed', () => this.windows.delete(w))
    this.track(this.lib as unknown as ElectronChromeExtensions, w.webContents, w)
    this.routeLinks(extensionId, w.webContents)
  }

  /** Links out of an extension's popup, window or panel: a tab in Orbit, or a window if it asks for one. */
  private routeLinks(extensionId: string, wc: WebContents): void {
    wc.setWindowOpenHandler(({ url, disposition, features, referrer }) => {
      // Web pages show in these windows too, and one may not open an extension's pages.
      const own = opensOwnPage(wc, url, referrer.url) && this.installed(extensionOf(url)!)
      const action = decideOpen(url, disposition, own)
      if (!this.main()) return { action: 'deny' }
      if (action === 'external') void shell.openExternal(url)
      if (action === 'popup' && url !== 'about:blank') {
        const size = Object.fromEntries(features.split(',').map((f) => f.split('=').map((x) => x.trim())))
        this.createWindow(extensionId, { url, width: Number(size.width) || undefined, height: Number(size.height) || undefined })
      } else if (action === 'tab' && url !== 'about:blank') this.openTab(extensionId, url, disposition !== 'background-tab')
      return { action: 'deny' }
    })
  }

  /** A small window a page opened (window.open with a size): extensions can fill in its forms too. */
  adoptPagePopup(w: BrowserWindow): void {
    if (w.webContents.session === this.session) this.track(this.lib as unknown as ElectronChromeExtensions, w.webContents, w)
  }

  // ---------- chrome.tabs ----------

  private tab(id: unknown, e: Caller): WebContents {
    const { store } = this.lib.ctx
    const wc = typeof id === 'number' ? store.getTabById(id) : this.activeTab(e)
    if (!wc) throw new Error(typeof id === 'number' ? `No tab with id: ${id}.` : 'No active tab')
    return wc
  }

  private windowOf(e: Caller): BrowserWindow | undefined {
    const { store } = this.lib.ctx
    const own = e.type === 'frame' ? store.tabToWindow.get(e.sender) : undefined
    return own && !own.isDestroyed() ? own : (store.getLastFocusedWindow() ?? undefined)
  }

  private activeTab(e: Caller): WebContents | undefined {
    const w = this.windowOf(e)
    return w && this.lib.ctx.store.getActiveTabFromWindow(w)
  }

  private provideTabs(): void {
    const { router, store } = this.lib.ctx
    const { tabs } = this.lib.api
    const details = (wc: WebContents): TabDetails => {
      const d = { ...tabs.getTabDetails(wc) }
      d.highlighted = d.selected = d.active
      // The library's notes are from the last event; the address may be newer.
      if (wc.getURL()) Object.assign(d, { url: wc.getURL(), title: wc.getTitle(), status: wc.isLoading() ? 'loading' : 'complete' })
      d.index = [...store.tabs].filter((t) => store.tabToWindow.get(t) === store.tabToWindow.get(wc)).indexOf(wc)
      return d
    }
    // What a suppressed welcome tab looks like to the extension: a tab that is gone.
    const none = (url?: string) => ({ id: -1, index: -1, windowId: -1, active: false, highlighted: false, pinned: false, incognito: false, url })

    const told = (e: Caller, wc: WebContents): TabDetails => this.shown(e.extension, details(wc))

    router.handle('tabs.create', (e, d: { url?: string; active?: boolean; selected?: boolean } = {}) => {
      const url = d.url ? this.resolve(e, d.url) : NEW_TAB
      if (this.quiet(e)) return none(url)
      return told(e, this.openTab(e.extension.id, url, (d.active ?? d.selected) !== false))
    })
    router.handle('tabs.get', (e, id: number) => told(e, this.tab(id, e)))
    router.handle('tabs.getCurrent', (e) => (e.type === 'frame' && store.tabs.has(e.sender) ? told(e, e.sender) : undefined))
    router.handle('tabs.query', (e, q: { currentWindow?: boolean; lastFocusedWindow?: boolean; windowId?: number; windowType?: string; index?: number; highlighted?: boolean } = {}) => {
      const { currentWindow, lastFocusedWindow, windowId, windowType, index, highlighted, ...rest } = q ?? {}
      const here = this.windowOf(e)?.id
      const last = store.getLastFocusedWindow()?.id
      const byPage = 'url' in rest || 'title' in rest
      return tabs
        .query(e, rest)
        .filter((t) => !byPage || this.maySee(e.extension, store.getTabById(t.id), t.url))
        .map((t) => this.shown(e.extension, { ...t, ...pick(store.getTabById(t.id), details) }))
        .filter(
          (t) =>
            (currentWindow === undefined || (t.windowId === here) === currentWindow) &&
            (lastFocusedWindow === undefined || (t.windowId === last) === lastFocusedWindow) &&
            (windowId === undefined || t.windowId === (windowId === -2 ? here : windowId)) &&
            (windowType === undefined || windowType === this.typeOf(t.windowId)) &&
            (index === undefined || t.index === index) &&
            (highlighted === undefined || t.active === highlighted),
        )
    })
    router.handle('tabs.update', (e, a: unknown, b?: unknown) => {
      const [id, p] = (typeof a === 'object' && a !== null ? [undefined, a] : [a ?? undefined, b ?? {}]) as [number | undefined, { url?: string; active?: boolean; selected?: boolean; highlighted?: boolean; muted?: boolean }]
      const wc = this.tab(id, e)
      if (p.url) this.go(wc, this.resolve(e, p.url))
      if (typeof p.muted === 'boolean') wc.setAudioMuted(p.muted)
      if ((p.active || p.selected || p.highlighted) && !this.quiet(e)) this.activate(wc)
      wc.emit('tab-updated')
      return told(e, wc)
    })
    router.handle('tabs.remove', (_e, ids: number | number[]) => {
      const o = this.host.orbit()
      for (const id of [ids].flat()) {
        const wc = store.getTabById(id)
        if (!wc) throw new Error(`No tab with id: ${id}.`)
        const viewId = o?.viewIdOf(wc)
        // An app of yours stays: an extension closes tabs, not what you keep in the sidebar.
        if (viewId && o!.state.tabs[viewId]) o!.run({ type: 'closeTab', tabId: viewId })
        else if (!viewId) store.tabToWindow.get(wc)?.close()
      }
    })
    router.handle('tabs.duplicate', (e, id: number) => told(e, this.openTab(e.extension.id, this.tab(id, e).getURL())))
    router.handle('tabs.highlight', (e, d: { tabs: number | number[] }) => {
      const at = [d.tabs].flat()[0]
      const w = this.windowOf(e)
      const wc = [...store.tabs].filter((t) => store.tabToWindow.get(t) === w)[at]
      if (wc) this.activate(wc)
      return w && this.windowDetails(w, e)
    })
    // The order of the sidebar is yours.
    router.handle('tabs.move', (e, ids: number | number[]) => (Array.isArray(ids) ? ids.map((id) => told(e, this.tab(id, e))) : told(e, this.tab(ids, e))))
    router.handle('tabs.captureVisibleTab', async (e, a?: unknown, b?: unknown) => {
      const o = (typeof a === 'object' ? a : b) as { format?: string; quality?: number } | undefined
      const wc = this.tab(undefined, e)
      if (!this.usedOn(e.extension, wc) && !this.granted(e.extension).origins.includes('<all_urls>'))
        throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.")
      const image = await wc.capturePage()
      return o?.format === 'jpeg' ? `data:image/jpeg;base64,${image.toJPEG(clamp(o.quality ?? 92, 0, 100)).toString('base64')}` : image.toDataURL()
    })
    // What the page says it is written in; Orbit has no detector of its own.
    router.handle('tabs.detectLanguage', async (e, id?: number) => {
      const wc = this.tab(id ?? undefined, e)
      const lang: unknown = M.isWebUrl(wc.getURL()) ? await wc.mainFrame.executeJavaScript('document.documentElement.lang').catch(() => '') : ''
      return typeof lang === 'string' && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(lang) ? lang : 'und'
    })
    router.handle('search.query', (e, q: { text: string; disposition?: string; tabId?: number }) => {
      const url = SEARCH + encodeURIComponent(q.text)
      if (q.tabId !== undefined || !q.disposition || q.disposition === 'CURRENT_TAB') this.go(this.tab(q.tabId, e), url)
      else this.openTab(e.extension.id, url)
    })
  }

  // ---------- chrome.windows ----------

  private typeOf(windowId: number): string {
    const main = this.main()
    return main && main.id === windowId ? 'normal' : 'popup'
  }

  private windowDetails(w: BrowserWindow, e: Caller): Record<string, unknown> {
    const d = this.lib.api.windows.createWindowDetails(w)
    return { ...d, tabs: (d.tabs as TabDetails[] | undefined)?.map((t) => this.shown(e.extension, t)), type: this.typeOf(w.id) }
  }

  private provideWindows(): void {
    const { router, store } = this.lib.ctx
    const find = (id: number, e: Caller): BrowserWindow => {
      const w = id === -2 ? this.windowOf(e) : store.getWindowById(id)
      if (!w) throw new Error(`No window with id: ${id}.`)
      return w
    }
    router.handle('windows.get', (e, id: number) => this.windowDetails(find(id, e), e))
    router.handle('windows.getCurrent', (e) => this.windowDetails(find(-2, e), e))
    router.handle('windows.getLastFocused', (e) => this.windowDetails(store.getLastFocusedWindow() ?? find(-2, e), e))
    router.handle('windows.getAll', (e, q?: { windowTypes?: string[] }) =>
      [...store.windows].filter((w) => !w.isDestroyed()).map((w) => this.windowDetails(w, e)).filter((w) => !q?.windowTypes || q.windowTypes.includes(w.type as string)),
    )
    router.handle('windows.create', (e, d: { url?: string | string[]; tabId?: number; type?: string; width?: number; height?: number; left?: number; top?: number; focused?: boolean; state?: string } = {}) => {
      const id = e.extension.id
      const urls = [d.url ?? []].flat().map((u) => this.resolve(e, u))
      if (this.quiet(e)) return { id: -1, focused: false, tabs: [], type: d.type ?? 'normal', alwaysOnTop: false, incognito: false }
      if (!urls.length && d.tabId !== undefined) urls.push(this.tab(d.tabId, e).getURL())
      // Orbit has one window for pages: a whole new browser window is a tab in it. Popups are windows of their own.
      if (d.type !== 'popup' && d.type !== 'panel') {
        for (const u of urls.length ? urls : [NEW_TAB]) this.openTab(id, u, d.focused !== false)
        return this.windowDetails(this.main()!, e)
      }
      const w = this.createWindow(id, { ...d, url: urls[0] })
      for (const u of urls.slice(1)) this.openTab(id, u, false)
      return this.windowDetails(w, e)
    })
    router.handle('windows.update', (e, id: number, p: { focused?: boolean; state?: string; left?: number; top?: number; width?: number; height?: number; drawAttention?: boolean } = {}) => {
      const w = find(id, e)
      if (this.windows.has(w)) {
        const b = w.getBounds()
        if ([p.left, p.top, p.width, p.height].some((x) => x !== undefined))
          w.setBounds({ x: Math.round(p.left ?? b.x), y: Math.round(p.top ?? b.y), width: clamp(p.width ?? b.width, 120, 4000), height: clamp(p.height ?? b.height, 80, 4000) })
      }
      if (p.state === 'minimized') w.minimize()
      else if (p.state === 'maximized') w.maximize()
      else if (p.state === 'fullscreen') w.setFullScreen(true)
      else if (p.state === 'normal') {
        if (w.isFullScreen()) w.setFullScreen(false)
        else if (w.isMinimized() || w.isMaximized()) w.restore()
      }
      if (p.focused) {
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
      } else if (p.focused === false) w.blur()
      if (p.drawAttention && !w.isFocused()) w.flashFrame(true)
      return this.windowDetails(w, e)
    })
    // Orbit's own window is not an extension's to close.
    router.handle('windows.remove', (e, id: number) => {
      const w = find(id, e)
      if (this.windows.has(w)) w.close()
    })
  }

  // ---------- the button and its popup ----------

  private provideAction(): void {
    const { router, store } = this.lib.ctx
    const { browserAction } = this.lib.api
    const click = browserAction.activate.bind(browserAction)
    // The buttons are in Orbit's window: they go by its page, also while an extension's own window is in front.
    // What an extension set for that page (a badge, a title) counts over what it set for all.
    router.handle(
      'browserAction.getState',
      () => {
        const main = this.main()
        const tab = main && store.getActiveTabFromWindow(main)?.id
        return { activeTabId: tab, actions: browserAction.getState().actions.map((a) => ({ ...a, ...(tab === undefined ? {} : a.tabs[tab]) })) }
      },
      { allowRemote: true, extensionContext: false },
    )
    router.handle(
      'browserAction.activate',
      (e, d: ActionClick) => {
        // Only Orbit's own buttons press an extension's button, never a web page or another extension.
        const o = this.host.orbit()
        if (!o?.isOwnUi(e.sender)) return
        const at = o.viewOffset(e.sender)
        const details = { ...d, tabId: this.pageTab(d.tabId), anchorRect: { ...d.anchorRect, x: d.anchorRect.x + at.x, y: d.anchorRect.y + at.y } }
        if (d.eventType === 'click') this.press(details)
        else click(e, details)
      },
      { allowRemote: true, extensionContext: false },
    )
    const open = (e: Caller) => {
      const o = this.host.orbit()
      if (!this.inFront(e.extension.id) || !o) throw new Error('Could not find an active browser window.')
      const r = o.contentRect()
      this.lib.api.browserAction.activateClick({ eventType: 'click', extensionId: e.extension.id, tabId: this.pageTab(), anchorRect: { x: r.x + r.width - 32, y: r.y, width: 24, height: 8 } })
    }
    router.handle('browserAction.openPopup', open)
  }

  /** The tab a button acts on: the one given if it is still there, else the page in Orbit's window. */
  private pageTab(id = -1): number {
    const { store } = this.lib.ctx
    const main = this.main()
    return store.getTabById(id)?.id ?? (main && store.getActiveTabFromWindow(main)?.id) ?? -1
  }

  /** You pressed an extension's button (or its shortcut). */
  private press(d: ActionClick): void {
    const id = d.extensionId
    this.quietUntil.delete(id)
    this.use(id, this.lib.ctx.store.getTabById(d.tabId))
    const p = this.panels.get(id)
    if (p?.onClick && this.panelPath(id, d.tabId)) {
      if (this.panel?.extensionId === id && this.host.orbit()?.hasSidePanel(this.panel.view)) this.closePanel()
      else this.openPanel(id, d.tabId)
      return
    }
    // Pressing the button takes the focus from its open popup, which closes; that press is not to open it again.
    if (this.popupClosed.id === id && Date.now() - this.popupClosed.at < 250) return
    this.lib.api.browserAction.activateClick(d)
  }

  private fixPopup(p: Popup): void {
    const w = p.browserWindow
    if (!w) return
    const wc = w.webContents
    viewTypes.set(wc, 'popup')
    // It starts tiny, so its scroll bar would count in its size, and stay.
    wc.on('dom-ready', () => void wc.insertCSS('html::-webkit-scrollbar, body::-webkit-scrollbar { display: none }').catch(() => {}))
    w.once('closed', () => (this.popupClosed = { id: p.extensionId, at: Date.now() }))
    this.routeLinks(p.extensionId, wc)
    wc.on('before-input-event', (e, input) => {
      if (input.type !== 'keyDown' || input.key !== 'Escape') return
      e.preventDefault()
      p.destroy()
    })
    // The library sizes the popup to its content, then shrinks it to 25×25 once it has loaded, and never shows one
    // whose size was not reported.
    let size: { width: number; height: number } | undefined
    wc.on('preferred-size-changed', (_e, s) => (size = s))
    const setSize = p.setSize.bind(p)
    p.setSize = (s) => setSize(size ?? s)
    const place = p.updatePosition.bind(p)
    p.updatePosition = () => {
      place()
      if (w.isDestroyed()) return
      const b = w.getBounds()
      const a = screen.getDisplayMatching(b).workArea
      const x = clamp(b.x, a.x, Math.max(a.x, a.x + a.width - b.width))
      const y = clamp(b.y, a.y, Math.max(a.y, a.y + a.height - b.height))
      if (x !== b.x || y !== b.y) w.setBounds({ ...b, x, y })
    }
    void p.whenReady().then(async () => {
      if (p.isDestroyed()) return
      await new Promise((r) => setTimeout(r, 250))
      if (p.isDestroyed() || !p.hidden) return
      const s = await wc.executeJavaScript('({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })').catch(() => undefined)
      if (p.isDestroyed() || !p.hidden) return
      size ??= s && s.width > 25 ? s : { width: 360, height: 480 }
      p.setSize({})
      p.updatePosition()
      p.show()
    })
  }

  // ---------- chrome.sidePanel ----------

  private panelOf(id: string) {
    let p = this.panels.get(id)
    if (!p) {
      const path = this.session.extensions.getExtension(id)?.manifest.side_panel?.default_path as string | undefined
      this.panels.set(id, (p = { path, enabled: true, onClick: false, tabs: new Map() }))
    }
    return p
  }

  private panelPath(id: string, tabId?: number): string | undefined {
    const p = this.panelOf(id)
    const own = tabId === undefined ? undefined : p.tabs.get(tabId)
    return (own?.enabled ?? p.enabled) ? (own?.path ?? p.path) : undefined
  }

  private openPanel(id: string, tabId?: number): void {
    const o = this.host.orbit()
    const ext = this.session.extensions.getExtension(id)
    const path = this.panelPath(id, tabId)
    if (!o || !ext) return
    if (!path) throw new Error('No active side panel')
    const url = new URL(path, ext.url).href
    if (!isInstalledExtensionPage(url, (x) => x === id)) throw new Error('Invalid side panel path')
    if (this.panel?.extensionId === id) {
      if (this.panel.url !== url) load(this.panel.view.webContents, url)
      this.panel.url = url
      o.setSidePanel(this.host.appId, this.panel.view)
      return
    }
    this.closePanel()
    const view = new WebContentsView({ webPreferences: { session: this.session, sandbox: true, contextIsolation: true } })
    view.setBackgroundColor('#ffffff')
    viewTypes.set(view.webContents, 'side_panel')
    this.panel = { extensionId: id, view, url }
    this.routeLinks(id, view.webContents)
    view.webContents.once('destroyed', () => {
      if (this.panel?.view === view) this.closePanel()
    })
    load(view.webContents, url)
    o.setSidePanel(this.host.appId, view)
    this.lib.ctx.router.sendEvent(id, 'sidePanel.onOpened', { windowId: o.win.id, path })
  }

  /** You went to another tab of this app: the panel shows what it has for that one, or steps aside. */
  selected(wc: WebContents): void {
    const p = this.panel
    const o = this.host.orbit()
    if (!p || !o || !this.main() || !this.lib.ctx.store.tabs.has(wc)) return
    const path = this.panelPath(p.extensionId, wc.id)
    if (path) this.openPanel(p.extensionId, wc.id)
    else o.setSidePanel(this.host.appId, undefined)
  }

  private closePanel(): void {
    const p = this.panel
    if (!p) return
    this.panel = undefined
    const o = this.host.orbit()
    o?.setSidePanel(this.host.appId, undefined)
    if (!p.view.webContents.isDestroyed()) p.view.webContents.close()
    if (this.main()) this.lib.ctx.router.sendEvent(p.extensionId, 'sidePanel.onClosed', { windowId: this.main()!.id })
  }

  private providePanel(): void {
    this.withPermission('sidePanel', 'sidePanel.open', (e, d: { tabId?: number } = {}) => {
      if (this.quiet(e)) return
      this.openPanel(e.extension.id, d.tabId ?? this.pageTab())
      const here = this.lib.ctx.store.getTabById(this.pageTab())
      if (here && d.tabId !== undefined && d.tabId !== here.id) this.selected(here)
    })
    this.withPermission('sidePanel', 'sidePanel.close', (e) => { if (this.panel?.extensionId === e.extension.id) this.closePanel() })
    this.withPermission('sidePanel', 'sidePanel.setOptions', (e, d: { tabId?: number; path?: string; enabled?: boolean }) => {
      const p = this.panelOf(e.extension.id)
      const { tabId, ...set } = d
      if (set.path && !isInstalledExtensionPage(this.resolve(e, set.path), (x) => x === e.extension.id)) throw new Error('Invalid side panel path')
      if (tabId !== undefined) p.tabs.set(tabId, { ...p.tabs.get(tabId), ...set })
      else Object.assign(p, set)
      if (this.panel?.extensionId !== e.extension.id) return
      const active = this.lib.ctx.store.getTabById(this.pageTab())
      if (!p.enabled && ![...p.tabs.values()].some((t) => t.enabled)) this.closePanel()
      else if (active) this.selected(active)
    })
    this.withPermission('sidePanel', 'sidePanel.getOptions', (e, d: { tabId?: number } = {}) => {
      const p = this.panelOf(e.extension.id)
      return { path: p.path, enabled: p.enabled, ...(d.tabId === undefined ? {} : { ...p.tabs.get(d.tabId), tabId: d.tabId }) }
    })
    this.withPermission('sidePanel', 'sidePanel.setPanelBehavior', (e, d: { openPanelOnActionClick?: boolean }) => {
      if (d.openPanelOnActionClick !== undefined) this.panelOf(e.extension.id).onClick = d.openPanelOnActionClick
    })
    this.withPermission('sidePanel', 'sidePanel.getPanelBehavior', (e) => ({ openPanelOnActionClick: this.panelOf(e.extension.id).onClick }))
    this.lib.ctx.store.on('tab-removed', (id: number) => { for (const p of this.panels.values()) p.tabs.delete(id) })
  }

  // ---------- chrome.downloads ----------

  private provideDownloads(): void {
    const { router } = this.lib.ctx
    const describe = (d: { item: DownloadItem; id: number; url: string; startTime: string; extensionId: string }) => ({
      id: d.id, url: d.url, finalUrl: d.item.getURL(), filename: d.item.getSavePath(), mime: d.item.getMimeType(), startTime: d.startTime,
      bytesReceived: d.item.getReceivedBytes(), totalBytes: d.item.getTotalBytes() || -1, fileSize: d.item.getTotalBytes() || -1, paused: d.item.isPaused(),
      state: d.item.getState() === 'completed' ? 'complete' : d.item.getState() === 'progressing' ? 'in_progress' : 'interrupted',
      exists: existsSync(d.item.getSavePath()), byExtensionId: d.extensionId, danger: 'safe', incognito: false, canResume: d.item.canResume(),
    })
    const get = (e: Caller, id: number) => {
      const d = this.items.get(id)
      if (!d || d.extensionId !== e.extension.id) throw new Error('Invalid download id')
      return d
    }
    this.withPermission('downloads', 'downloads.download', (e, o: { url: string; filename?: string; saveAs?: boolean; headers?: { name: string; value: string }[] }) => {
      const scheme = URL.canParse(o.url) ? new URL(o.url).protocol : ''
      if (!['http:', 'https:', 'data:', 'blob:'].includes(scheme)) throw new Error('Invalid URL')
      if (scheme === 'blob:' && !o.url.startsWith(`blob:chrome-extension://${e.extension.id}/`)) throw new Error('Invalid URL')
      const name = o.filename?.replaceAll('\\', '/')
      const wanted = name && normalizePath(name)
      if (wanted && (wanted.startsWith('/') || wanted.split(sep).includes('..') || /^[a-z]:/i.test(wanted))) throw new Error('Invalid filename')
      // Two requests for one address cannot be told apart when they start, so they start one after the other.
      const before = this.starting.get(o.url)
      const start = (before ?? Promise.resolve()).catch(() => {}).then(() => new Promise<number>((done, fail) => {
        const id = this.nextDownload++
        // A blob belongs to the page that made it; that page starts the download then.
        const from = scheme === 'blob:' && e.type === 'frame' ? e.sender : undefined
        const take = (_e: unknown, item: DownloadItem, wc?: WebContents): void => {
          // Not one a page started, nor one that another request already has.
          if (taken.has(item) || (wc ?? undefined) !== from) return
          // The address asked for, not where it led: that may be what another request asks for.
          if ((item.getURLChain()[0] ?? item.getURL()) !== o.url) return
          stop()
          taken.add(item)
          try {
            if (!o.saveAs) item.setSavePath(placeIn(app.getPath('downloads'), wanted || basename(item.getFilename()) || 'download'))
          } catch (err) {
            item.cancel()
            return fail(err)
          }
          const d = { item, extensionId: e.extension.id, id, url: o.url, startTime: new Date().toISOString() }
          this.items.set(id, d)
          router.sendEvent(e.extension.id, 'downloads.onCreated', describe(d))
          item.once('done', (_x, state) =>
            router.sendEvent(e.extension.id, 'downloads.onChanged', { id, state: { previous: 'in_progress', current: state === 'completed' ? 'complete' : 'interrupted' }, ...(state === 'completed' ? {} : { error: { current: state === 'cancelled' ? 'USER_CANCELED' : 'NETWORK_FAILED' } }) }),
          )
          done(id)
        }
        const timer = setTimeout(() => { stop(); fail(new Error('The download did not start')) }, 30000)
        const stop = () => { clearTimeout(timer); this.session.off('will-download', take) }
        this.session.on('will-download', take)
        const options = o.headers?.length ? { headers: Object.fromEntries(o.headers.map((h) => [h.name, h.value])) } : undefined
        if (from) from.downloadURL(o.url)
        else this.session.downloadURL(o.url, options)
      }))
      this.starting.set(o.url, start)
      void start.catch(() => {}).then(() => { if (this.starting.get(o.url) === start) this.starting.delete(o.url) })
      return start
    })
    this.withPermission('downloads', 'downloads.search', (e, q: { id?: number; state?: string } = {}) =>
      [...this.items.values()].filter((d) => d.extensionId === e.extension.id).map(describe).filter((d) => (q.id === undefined || d.id === q.id) && (!q.state || d.state === q.state)))
    this.withPermission('downloads', 'downloads.cancel', (e, id: number) => get(e, id).item.cancel())
    this.withPermission('downloads', 'downloads.pause', (e, id: number) => get(e, id).item.pause())
    this.withPermission('downloads', 'downloads.resume', (e, id: number) => get(e, id).item.resume())
    this.withPermission('downloads', 'downloads.show', (e, id: number) => shell.showItemInFolder(get(e, id).item.getSavePath()))
    this.withPermission('downloads', 'downloads.showDefaultFolder', () => void shell.openPath(app.getPath('downloads')))
    this.withPermission('downloads', 'downloads.erase', (e, q: { id?: number } = {}) => {
      const ids = [...this.items.values()].filter((d) => d.extensionId === e.extension.id && (q.id === undefined || d.id === q.id) && d.item.getState() !== 'progressing').map((d) => d.id)
      for (const id of ids) this.items.delete(id)
      return ids
    })
    // Opening or deleting a file by itself is more than an extension gets here: it is shown in its folder instead.
    this.withPermission('downloads', 'downloads.open', (e, id: number) => shell.showItemInFolder(get(e, id).item.getSavePath()))
    this.withPermission('downloads', 'downloads.removeFile', () => { throw new Error('downloads.removeFile is not available in Orbit') })
  }

  // ---------- the rest ----------

  private provideRest(): void {
    const { router } = this.lib.ctx
    router.handle('orbit.lifecycle', (e) => {
      const id = e.extension.id
      const events = this.pending.get(id) ?? []
      this.pending.delete(id)
      if (events.length) this.onTold(id)
      return events
    })
    router.handle('runtime.openOptionsPage', (e) => {
      const m = e.extension.manifest
      const page = m.options_ui?.page ?? m.options_page
      if (!page) throw new Error('Could not create an options page.')
      if (this.quiet(e)) return
      const url = this.resolve(e, page)
      const open = [...this.lib.ctx.store.tabs].find((t) => !t.isDestroyed() && t.getURL().split(/[?#]/)[0] === url.split(/[?#]/)[0])
      if (open) this.activate(open)
      else this.openTab(e.extension.id, url)
    })
    router.handle('contextMenus.update', (e, id: string, props: object) => {
      const items = this.lib.api.contextMenus.menus.get(e.extension.id)
      const item = items?.get(id)
      if (!item) throw new Error(`Cannot find menu item with id ${id}`)
      Object.assign(item, props)
    })
    this.withPermission('management', 'management.getAll', () => this.session.extensions.getAllExtensions().map(manage))
    this.withPermission('management', 'management.get', (_e, id: string) => {
      const x = this.session.extensions.getExtension(id)
      if (!x) throw new Error(`Failed to find extension with id ${id}.`)
      return manage(x)
    })
    router.handle('commands.getAll', (e) =>
      Object.entries((e.extension.manifest.commands ?? {}) as Record<string, ManifestCommand>).map(([name, c]) => ({ name, description: c.description ?? '', shortcut: suggested(c) ?? '' })),
    )
    this.withPermission('identity', 'identity.launchWebAuthFlow', (e, d: { url: string; interactive?: boolean }) => this.signIn(e, d))
  }

  /** chrome.identity: a window that signs you in, and ends at an address made for the extension. */
  private signIn(e: Caller, d: { url: string; interactive?: boolean }): Promise<string> {
    if (!M.isWebUrl(d.url)) throw new Error('Authorization page could not be loaded.')
    const back = `https://${e.extension.id}.chromiumapp.org`
    return new Promise((done, fail) => {
      const main = this.main()
      if (!main) return fail(new Error('No current window'))
      const w = new BrowserWindow({ width: 520, height: 680, show: !!d.interactive, autoHideMenuBar: true, ...(d.interactive ? { parent: main } : {}), webPreferences: { session: this.session, sandbox: true, contextIsolation: true } })
      this.signIns.add(w)
      w.once('closed', () => this.signIns.delete(w))
      let over = false
      const end = (f: () => void) => {
        if (over) return
        over = true
        clearTimeout(timer)
        f()
        if (!w.isDestroyed()) w.destroy()
      }
      const timer = d.interactive ? undefined : setTimeout(() => end(() => fail(new Error('User interaction required.'))), 15000)
      const check = (ev: { preventDefault?: () => void } | undefined, url: string) => {
        if (!URL.canParse(url) || new URL(url).origin !== back) return
        ev?.preventDefault?.()
        end(() => done(url))
      }
      w.webContents.on('will-redirect', (ev) => ev.isMainFrame && check(ev, ev.url))
      w.webContents.on('will-navigate', (ev) => ev.isMainFrame && check(ev, ev.url))
      w.webContents.on('did-start-navigation', (ev) => ev.isMainFrame && check(undefined, ev.url))
      w.webContents.setWindowOpenHandler(({ url }) => ({ action: M.isWebUrl(url) || url === 'about:blank' ? 'allow' : 'deny' }))
      w.once('closed', () => end(() => fail(new Error('The user did not approve access.'))))
      load(w.webContents, d.url)
    })
  }

  /** A key pressed in one of this session's pages: an extension's shortcut? Orbit's own shortcuts come first. */
  key(input: Input, menu: Menu | null): boolean {
    if (input.type !== 'keyDown' || input.isAutoRepeat || !(input.control || input.meta || input.alt)) return false
    const mac = process.platform === 'darwin'
    for (const ext of this.session.extensions.getAllExtensions()) {
      for (const [name, c] of Object.entries((ext.manifest.commands ?? {}) as Record<string, ManifestCommand>)) {
        const s = parseShortcut(suggested(c), mac)
        if (!s || !matchesShortcut(s, input)) continue
        if (accelerators(menu).some((a) => { const own = parseShortcut(a, mac); return own && sameShortcut(own, s) })) return false
        const o = this.host.orbit()
        if (!o) return false
        this.quietUntil.delete(ext.id)
        if (/^_execute_(browser_)?action$/.test(name)) {
          const r = o.contentRect()
          this.press({ eventType: 'click', extensionId: ext.id, tabId: this.pageTab(), anchorRect: { x: r.x + r.width - 32, y: r.y, width: 24, height: 8 } })
        } else {
          const wc = this.lib.ctx.store.getActiveTabFromWindow(o.win)
          this.use(ext.id, wc)
          this.lib.ctx.router.sendEvent(ext.id, 'commands.onCommand', name, wc && this.lib.api.tabs.getTabDetails(wc))
        }
        return true
      }
    }
    return false
  }
}

interface ManifestCommand {
  description?: string
  suggested_key?: { default?: string; mac?: string; linux?: string; windows?: string }
}

function suggested(c: ManifestCommand): string | undefined {
  const k = c.suggested_key
  return (process.platform === 'darwin' ? k?.mac : process.platform === 'win32' ? k?.windows : k?.linux) ?? k?.default
}

function accelerators(menu: Menu | null): string[] {
  return (menu?.items ?? []).flatMap((i) => [...(i.accelerator ? [String(i.accelerator)] : []), ...accelerators(i.submenu ?? null)])
}

function manage(x: Extension) {
  const m = x.manifest
  return {
    id: x.id, name: x.name, shortName: m.short_name ?? x.name, version: x.version, description: m.description ?? '', enabled: true, mayDisable: true, type: 'extension', installType: 'normal',
    homepageUrl: m.homepage_url ?? '', updateUrl: m.update_url ?? '', optionsUrl: m.options_ui?.page ?? m.options_page ?? '', offlineEnabled: false,
    permissions: m.permissions ?? [], hostPermissions: m.host_permissions ?? [], icons: Object.entries(m.icons ?? {}).map(([size, p]) => ({ size: Number(size), url: new URL(p as string, x.url).href })),
  }
}

/**
 * An extension's page opening another page of the same extension. A web page in a frame of it may hide where the
 * request came from; then it is the frame you are using that counts.
 */
export function opensOwnPage(wc: WebContents, url: string, referrer: string): boolean {
  const target = extensionOf(url)
  if (!target || target !== extensionOf(pageOf(wc)) || M.isWebUrl(referrer)) return false
  const foreign = (u: string | undefined) => extensionOf(u ?? '') !== target && u !== 'about:blank' && !!u
  return !wc.mainFrame.framesInSubtree.some((f) => foreign(f.url)) || (!!wc.focusedFrame && !foreign(wc.focusedFrame.url))
}

/** The page a tab shows now (getURL already tells of one it is still going to). */
function pageOf(wc: WebContents): string {
  return wc.isDestroyed() ? '' : (wc.mainFrame?.url ?? '')
}

/** Start loading a page; where it fails, the page itself says so. */
function load(wc: WebContents, url: string): void {
  void wc.loadURL(url).catch(() => {})
}

function clamp(n: number, low: number, high: number): number {
  return Math.round(Math.min(high, Math.max(low, n)))
}

function pick<T, R>(x: T | undefined, f: (x: T) => R): R | undefined {
  return x === undefined ? undefined : f(x)
}

/** Files downloads are to make; until one has data, nothing is there yet. */
const promised = new Set<string>()

/** Where a download goes: inside the folder, also after links in it are followed, and never over a file there. */
function placeIn(folder: string, name: string): string {
  const parts = name.split(sep).filter((p) => p && p !== '.')
  const file = parts.pop() ?? 'download'
  let dir = realpathSync(folder)
  for (const p of parts) {
    dir = join(dir, p)
    const there = lstatSync(dir, { throwIfNoEntry: false })
    if (!there) mkdirSync(dir)
    else if (!there.isDirectory()) throw new Error('Invalid filename')
  }
  const free = (n: string) => !promised.has(join(dir, n)) && !lstatSync(join(dir, n), { throwIfNoEntry: false })
  const use = (n: string) => {
    promised.add(join(dir, n))
    return join(dir, n)
  }
  if (free(file)) return use(file)
  // "photo.png" → "photo (1).png" when there is one already.
  const dot = file.lastIndexOf('.')
  const [stem, end] = dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, '']
  for (let i = 1; ; i++) if (free(`${stem} (${i})${end}`)) return use(`${stem} (${i})${end}`)
}

// ---------- scripts run in pages for an extension ----------

/** The world an extension's scripts get in a page, one per extension; other numbers are Electron's and Chromium's. */
const worlds = new Map<string, number>()
const FIRST_WORLD = 2000

/** An extension's world in the document now showing: where its messages go, and when its scripts can run. */
interface World {
  deliver: (msg: unknown, wc: WebContents) => Promise<unknown>
  ready: Promise<void>
}

/** Scripts put in pages for extensions, and the messages between the two. The page's side is src/preload/web.ts. */
class Injected {
  /** Per page: the extensions with scripts in the document now showing. */
  private readonly pages = new WeakMap<WebContents, Map<string, World>>()
  private readonly maps = new Set<Map<string, unknown>>()
  private readonly waiting = new Map<number, (answered: boolean, value: unknown) => void>()
  private next = 1

  async run(wc: WebContents, e: Extension, codes: string[], allowed: () => Promise<void>, deliver: (msg: unknown, wc: WebContents) => Promise<unknown>): Promise<unknown> {
    let world = worlds.get(e.id)
    if (!world) worlds.set(e.id, (world = FIRST_WORLD + worlds.size))
    let here = this.pages.get(wc)
    if (!here) {
      this.pages.set(wc, (here = new Map()))
      const map = here
      this.maps.add(map)
      wc.once('destroyed', () => this.maps.delete(map))
      wc.on('did-navigate', () => map.clear())
      wc.ipc.handle('orbit:ext-message', (ev, id: string, msg: unknown) => {
        const to = map.get(id)?.deliver
        if (!to || ev.senderFrame !== wc.mainFrame) throw new Error('Extension context invalidated.')
        return to(msg, wc)
      })
      wc.ipc.on('orbit:ext-reply', (_ev, id: number, answered: boolean, value: unknown) => this.waiting.get(id)?.(answered, value))
    }
    await allowed()
    let mine = here.get(e.id)
    if (!mine) {
      mine = { deliver, ready: this.prepare(wc, e, world) }
      here.set(e.id, mine)
    }
    try {
      await mine.ready
    } catch (err) {
      // The next script tries again.
      if (here.get(e.id) === mine) here.delete(e.id)
      throw err
    }
    let result: unknown
    for (const code of codes) {
      await allowed()
      // The map is emptied when another document comes, and may hold that one's world by now.
      if (here.get(e.id) !== mine) throw new Error('The page changed.')
      result = await wc.executeJavaScriptInIsolatedWorld(world, [{ code }])
    }
    return result
  }

  /** Give an extension's world its `chrome`. A script may overtake a message to the page, so wait until the page has answered. */
  private async prepare(wc: WebContents, e: Extension, world: number): Promise<void> {
    await new Promise<void>((done, no) => {
      const end = (error?: string) => {
        clearTimeout(timer)
        wc.off('did-navigate', gone)
        wc.off('destroyed', gone)
        wc.ipc.off('orbit:ext-world-ready', ready)
        if (error) no(new Error(error))
        else done()
      }
      const gone = () => end('The page changed.')
      const ready = (ev: Electron.IpcMainEvent, which: number) => { if (which === world && ev.senderFrame === wc.mainFrame) end() }
      const timer = setTimeout(() => end('The page did not answer.'), 10_000)
      wc.once('did-navigate', gone)
      wc.once('destroyed', gone)
      wc.ipc.on('orbit:ext-world-ready', ready)
      wc.mainFrame.send('orbit:ext-world', e.id, world)
    })
    await wc.executeJavaScriptInIsolatedWorld(world, [{ code: `(${chromeInPage})(${JSON.stringify({ id: e.id, url: e.url, manifest: e.manifest })})` }])
  }

  send(wc: WebContents, extensionId: string, msg: unknown): Promise<unknown> {
    if (!this.pages.get(wc)?.has(extensionId)) throw new Error('Could not establish connection. Receiving end does not exist.')
    return new Promise((done) => {
      const id = this.next++
      const end = (value?: unknown) => {
        clearTimeout(timer)
        this.waiting.delete(id)
        wc.off('did-navigate', gone)
        done(value)
      }
      const gone = () => end()
      const timer = setTimeout(end, 5 * 60_000)
      wc.once('did-navigate', gone)
      this.waiting.set(id, (answered, value) => end(answered ? value : undefined))
      wc.mainFrame.send('orbit:ext-to-page', extensionId, id, msg)
    })
  }

  /** The extension is gone: what its scripts still say goes nowhere. */
  forget(id: string): void {
    for (const map of this.maps) map.delete(id)
  }
}

/** Makes `chrome` in an extension's world in a page, from what the preload put there. Copied: it may use nothing outside itself. */
function chromeInPage(e: { id: string; url: string; manifest: object }): void {
  const g = globalThis as any
  const line = g.__orbitLine
  if (!line || g.chrome?.runtime?.sendMessage) return
  const listeners = new Set<(msg: unknown, sender: object, reply: (v?: unknown) => void) => unknown>()
  line.listen((msg: unknown, reply: (answered: boolean, v?: unknown) => void) => {
    let done = false
    const answer = (v?: unknown) => { if (!done) { done = true; reply(true, v) } }
    let later = false
    for (const f of [...listeners]) {
      try {
        const r = f(msg, { id: e.id }, answer) as { then?: unknown } | boolean | undefined
        if (r === true) later = true
        else if (r && typeof r === 'object' && typeof r.then === 'function') { later = true; void (r as unknown as Promise<unknown>).then(answer, () => answer()) }
      } catch (err) { console.error(err) }
    }
    if (!later && !done) reply(false)
  })
  const runtime = {
    id: e.id,
    getURL: (p = '') => new URL(p, e.url).href,
    getManifest: () => e.manifest,
    sendMessage(...all: unknown[]) {
      const cb = typeof all[all.length - 1] === 'function' ? (all.pop() as (v?: unknown) => void) : undefined
      // (extensionId, message, options) or (message, options)
      const msg = all.length > 1 && all[0] === e.id ? all[1] : all[0]
      const sent = line.send(msg) as Promise<unknown>
      if (!cb) return sent
      void sent.then(cb, () => cb())
      return undefined
    },
    onMessage: { addListener: (f: never) => void listeners.add(f), removeListener: (f: never) => void listeners.delete(f), hasListener: (f: never) => listeners.has(f) },
  }
  g.chrome = { runtime }
}
