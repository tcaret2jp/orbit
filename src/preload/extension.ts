// Runs in every extension page and service worker, twice: once before electron-chrome-extensions adds its Chrome
// APIs (that script ends by freezing `chrome`, so whole missing APIs have to be there first), and once after it, to
// repair and complete what it added. The main process side is src/main/extension-api.ts.
import { contextBridge, ipcRenderer } from 'electron'

type Bridge = {
  worker: boolean
  /** 'popup', 'side_panel' or 'tab'; Electron does not know. */
  view: string
  invoke(fn: string, args: unknown[]): Promise<{ value?: unknown; error?: string }>
  listen(event: string, cb: (...args: unknown[]) => void): void
}

const isWorker = process.type === ('service-worker' as string)

if (isWorker || location.href.startsWith('chrome-extension://')) {
  const bridge = (id: string): Bridge => ({
    worker: isWorker,
    view: isWorker ? '' : String(ipcRenderer.sendSync('orbit:ext-view')),
    // Errors travel as values, so their text reaches the extension without Electron's wrapping.
    invoke: (fn, args) =>
      ipcRenderer.invoke('crx-msg', id, fn, ...args).then(
        (value) => ({ value }),
        (e) => ({ error: String(e?.message ?? e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '') }),
      ),
    listen: (event, cb) => {
      ipcRenderer.on(`crx-${event}`, (_e, ...args) => cb(...args))
      ipcRenderer.send('crx-add-listener', id, event)
    },
  })
  const id = contextBridge.executeInMainWorld({ func: () => (globalThis as any).chrome?.runtime?.id as string | undefined })
  if (id) contextBridge.executeInMainWorld({ func: shim, args: [bridge(id)] })
}

/** Copied into the page's own world: it may use nothing from outside itself. */
function shim(bridge: Bridge): void {
  const chrome = (globalThis as any).chrome
  // Chromium's own `browser` is another object, without what is added to `chrome`; uBlock Origin prefers it.
  if ('browser' in globalThis) Object.defineProperty(globalThis, 'browser', { value: chrome, writable: true, enumerable: true, configurable: true })
  const manifest = chrome.runtime.getManifest()
  const has = (p: string): boolean => [...(manifest.permissions ?? []), ...(manifest.optional_permissions ?? [])].includes(p)
  const after = Object.isFrozen(chrome)

  /** Chrome's calling style: a promise, or a callback as the last argument with runtime.lastError. */
  const settle = (work: () => Promise<unknown>, cb?: (...a: unknown[]) => void): Promise<unknown> | undefined => {
    if (!cb) return work()
    work().then(
      (v) => cb(v),
      (e) => {
        try {
          Object.defineProperty(chrome.runtime, 'lastError', { value: { message: e.message }, configurable: true })
          cb()
        } finally {
          delete chrome.runtime.lastError
        }
      },
    )
    return undefined
  }
  const split = (args: unknown[]): [unknown[], ((...a: unknown[]) => void) | undefined] =>
    typeof args[args.length - 1] === 'function' ? [args.slice(0, -1), args[args.length - 1] as (...a: unknown[]) => void] : [args, undefined]
  const call = (fn: string, prepare?: (...a: any[]) => unknown[] | Promise<unknown[]>) => (...all: unknown[]) => {
    const [args, cb] = split(all)
    return settle(async () => {
      const r = await bridge.invoke(fn, prepare ? await prepare(...args) : args)
      if (r.error !== undefined) throw new Error(r.error)
      return r.value
    }, cb)
  }
  /** For what Orbit has no counterpart of: answers with nothing, instead of stopping the extension. */
  const nothing = (value?: unknown) => (...all: unknown[]) => settle(async () => value, split(all)[1])
  const missing = (what: string) => (...all: unknown[]) => settle(async () => { throw new Error(`${what} is not available in Orbit`) }, split(all)[1])

  class Event {
    listeners = new Set<(...a: any[]) => void>()
    started = false
    constructor(readonly start?: (emit: (...a: unknown[]) => void) => void) {}
    addListener(cb: (...a: any[]) => void): void {
      this.listeners.add(cb)
      if (this.started) return
      this.started = true
      this.start?.((...a) => this.emit(...a))
    }
    removeListener(cb: (...a: any[]) => void): void { this.listeners.delete(cb) }
    hasListener(cb: (...a: any[]) => void): boolean { return this.listeners.has(cb) }
    hasListeners(): boolean { return this.listeners.size > 0 }
    addRules(_rules: unknown, cb?: () => void): void { cb?.() }
    removeRules(_ids?: unknown, cb?: () => void): void { cb?.() }
    getRules(_ids?: unknown, cb?: (r: unknown[]) => void): void { cb?.([]) }
    emit(...args: unknown[]): void {
      for (const cb of [...this.listeners]) {
        // One listener's mistake must not keep the others from hearing.
        try { cb(...args) } catch (e) { console.error(e) }
      }
    }
  }
  const event = (name: string) => new Event((emit) => bridge.listen(name, emit))
  const silent = () => new Event()
  const events = (...names: string[]) => Object.fromEntries(names.map((n) => [n, silent()]))

  const kept = Symbol.for('orbit.getViews')
  if (!after) {
    // The library replaces this one with a list that is always empty.
    if (chrome.extension?.getViews) Object.defineProperty(globalThis, kept, { value: chrome.extension.getViews.bind(chrome.extension), configurable: true })
    const add = (name: string, api: () => object) => {
      if (chrome[name]) return
      Object.defineProperty(chrome, name, { value: api(), enumerable: true, configurable: true })
    }
    const setting = () => ({ get: nothing({ levelOfControl: 'not_controllable' }), set: nothing(), clear: nothing(), onChange: silent() })
    if (has('sidePanel'))
      add('sidePanel', () => ({
        open: call('sidePanel.open'),
        close: call('sidePanel.close'),
        setOptions: call('sidePanel.setOptions'),
        getOptions: call('sidePanel.getOptions'),
        setPanelBehavior: call('sidePanel.setPanelBehavior'),
        getPanelBehavior: call('sidePanel.getPanelBehavior'),
        getLayout: nothing({ side: 'right' }),
        onOpened: event('sidePanel.onOpened'),
        onClosed: event('sidePanel.onClosed'),
        Side: { LEFT: 'left', RIGHT: 'right' },
      }))
    if (has('identity') || has('identity.email'))
      add('identity', () => ({
        launchWebAuthFlow: call('identity.launchWebAuthFlow'),
        getRedirectURL: (path = '') => `https://${chrome.runtime.id}.chromiumapp.org/${String(path).replace(/^\//, '')}`,
        getAuthToken: missing('identity.getAuthToken'),
        removeCachedAuthToken: nothing(),
        clearAllCachedAuthTokens: nothing(),
        getProfileUserInfo: nothing({ email: '', id: '' }),
        getAccounts: nothing([]),
        onSignInChanged: silent(),
        AccountStatus: { SYNC: 'SYNC', ANY: 'ANY' },
      }))
    if (has('webRequest'))
      add('webRequest', () => ({
        ...events('onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onAuthRequired', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred', 'onActionIgnored'),
        handlerBehaviorChanged: nothing(),
        MAX_HANDLER_BEHAVIOR_CHANGED_CALLS_PER_10_MINUTES: 20,
        ResourceType: { MAIN_FRAME: 'main_frame', SUB_FRAME: 'sub_frame', STYLESHEET: 'stylesheet', SCRIPT: 'script', IMAGE: 'image', FONT: 'font', OBJECT: 'object', XMLHTTPREQUEST: 'xmlhttprequest', PING: 'ping', CSP_REPORT: 'csp_report', MEDIA: 'media', WEBSOCKET: 'websocket', OTHER: 'other' },
        OnBeforeRequestOptions: { BLOCKING: 'blocking', REQUEST_BODY: 'requestBody', EXTRA_HEADERS: 'extraHeaders' },
        OnBeforeSendHeadersOptions: { REQUEST_HEADERS: 'requestHeaders', BLOCKING: 'blocking', EXTRA_HEADERS: 'extraHeaders' },
        OnHeadersReceivedOptions: { BLOCKING: 'blocking', RESPONSE_HEADERS: 'responseHeaders', EXTRA_HEADERS: 'extraHeaders' },
      }))
    if (has('tabGroups'))
      add('tabGroups', () => ({ get: missing('tabGroups.get'), query: nothing([]), update: nothing(), move: nothing(), ...events('onCreated', 'onUpdated', 'onMoved', 'onRemoved'), TAB_GROUP_ID_NONE: -1, Color: {} }))
    if (has('bookmarks'))
      add('bookmarks', () => ({
        getTree: nothing([{ id: '0', title: '', children: [] }]), getSubTree: nothing([]), getChildren: nothing([]), get: nothing([]), getRecent: nothing([]), search: nothing([]),
        create: missing('bookmarks.create'), update: missing('bookmarks.update'), move: missing('bookmarks.move'), remove: missing('bookmarks.remove'), removeTree: missing('bookmarks.removeTree'),
        ...events('onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportBegan', 'onImportEnded'),
      }))
    if (has('history'))
      add('history', () => ({ search: nothing([]), getVisits: nothing([]), addUrl: nothing(), deleteUrl: nothing(), deleteRange: nothing(), deleteAll: nothing(), ...events('onVisited', 'onVisitRemoved') }))
    if (has('sessions'))
      add('sessions', () => ({ getRecentlyClosed: nothing([]), getDevices: nothing([]), restore: missing('sessions.restore'), onChanged: silent(), MAX_SESSION_RESULTS: 25 }))
    if (has('search')) add('search', () => ({ query: call('search.query'), Disposition: { CURRENT_TAB: 'CURRENT_TAB', NEW_TAB: 'NEW_TAB', NEW_WINDOW: 'NEW_WINDOW' } }))
    if (has('browsingData'))
      add('browsingData', () => Object.fromEntries(['remove', 'removeCache', 'removeCookies', 'removeDownloads', 'removeHistory', 'removeLocalStorage', 'removePasswords', 'settings'].map((n) => [n, missing(`browsingData.${n}`)])))
    if (has('tts'))
      add('tts', () => ({ speak: missing('tts.speak'), stop: nothing(), pause: nothing(), resume: nothing(), isSpeaking: nothing(false), getVoices: nothing([]), onVoicesChanged: silent() }))
    if (has('proxy')) add('proxy', () => ({ settings: setting(), onProxyError: silent() }))
    if (has('contentSettings'))
      add('contentSettings', () => Object.fromEntries(['cookies', 'images', 'javascript', 'location', 'popups', 'notifications', 'microphone', 'camera'].map((n) => [n, { get: nothing({ setting: 'allow' }), set: nothing(), clear: nothing(), getResourceIdentifiers: nothing([]) }])))
    if (has('debugger'))
      add('debugger', () => ({ attach: missing('debugger.attach'), detach: nothing(), sendCommand: missing('debugger.sendCommand'), getTargets: nothing([]), ...events('onEvent', 'onDetach') }))
    if (has('gcm')) add('gcm', () => ({ register: missing('gcm.register'), unregister: nothing(), send: missing('gcm.send'), ...events('onMessage', 'onMessagesDeleted', 'onSendError') }))
    if (has('declarativeContent')) {
      const Rule = class { constructor(o?: object) { Object.assign(this, o) } }
      add('declarativeContent', () => ({ onPageChanged: silent(), PageStateMatcher: Rule, ShowAction: Rule, ShowPageAction: Rule, SetIcon: Rule, RequestContentScript: Rule }))
    }
    if (manifest.omnibox) add('omnibox', () => ({ setDefaultSuggestion: nothing(), ...events('onInputStarted', 'onInputChanged', 'onInputEntered', 'onInputCancelled', 'onDeleteSuggestion') }))
    return
  }

  // ---------- after electron-chrome-extensions ----------

  // Its events cannot forget a listener and throw when asked about one.
  const proto = Object.getPrototypeOf(chrome.tabs.onCreated)
  const subscribe = proto.addListener
  const known = new WeakMap<object, Event>()
  const own = (e: object): Event => {
    let mine = known.get(e)
    if (!mine) known.set(e, (mine = new Event((emit) => subscribe.call(e, emit))))
    return mine
  }
  for (const name of ['addListener', 'removeListener', 'hasListener', 'hasListeners', 'addRules', 'removeRules', 'getRules'] as const)
    proto[name] = function (this: object, ...args: any[]) {
      return (own(this)[name] as (...a: any[]) => unknown)(...args)
    }

  // Electron never says that an extension was installed or updated, or that the browser started. Orbit does,
  // once per login, to the service worker (or background page) when it runs.
  const life = { onInstalled: new Event(), onStartup: new Event() }
  chrome.runtime.onInstalled = life.onInstalled
  chrome.runtime.onStartup = life.onStartup
  const background = bridge.worker || (manifest.background && !manifest.background.service_worker && (manifest.background.page ? location.pathname === `/${manifest.background.page}` : location.pathname === '/_generated_background_page.html'))
  if (background)
    void bridge.invoke('orbit.lifecycle', []).then(({ value }) => {
      for (const [name, detail] of (value as ['onInstalled' | 'onStartup', object | undefined][] | undefined) ?? []) life[name].emit(...(detail ? [detail] : []))
    })

  // Errors reach the extension, as in Chrome, instead of an undefined result it did not expect.
  const { tabs, windows, contextMenus, downloads, commands } = chrome
  Object.assign(tabs, {
    ...Object.fromEntries(['create', 'update', 'remove', 'query', 'get', 'getCurrent', 'duplicate', 'captureVisibleTab', 'highlight', 'move'].map((n) => [n, call(`tabs.${n}`)])),
    group: missing('tabs.group'),
    ungroup: nothing(),
    discard: nothing(),
    detectLanguage: call('tabs.detectLanguage'),
    TAB_ID_NONE: -1,
    TAB_INDEX_NONE: -1,
    MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND: 2,
  })
  Object.assign(windows, Object.fromEntries(['get', 'getCurrent', 'getLastFocused', 'getAll', 'create', 'update', 'remove'].map((n) => [n, call(`windows.${n}`)])), {
    WindowType: { NORMAL: 'normal', POPUP: 'popup', PANEL: 'panel', APP: 'app', DEVTOOLS: 'devtools' },
    WindowState: { NORMAL: 'normal', MINIMIZED: 'minimized', MAXIMIZED: 'maximized', FULLSCREEN: 'fullscreen' },
    CreateType: { NORMAL: 'normal', POPUP: 'popup', PANEL: 'panel' },
  })
  if (chrome.permissions)
    Object.assign(chrome.permissions, Object.fromEntries(['contains', 'getAll', 'request', 'remove'].map((n) => [n, call(`permissions.${n}`)])), {
      // As in Chrome, a page asks only when you press something in it.
      request: call('permissions.request', (p) => {
        const pressed = !bridge.worker && navigator.userActivation.isActive
        if (!bridge.worker && !pressed) throw new Error('This function must be called during a user gesture')
        return [p, pressed]
      }),
      onAdded: event('permissions.onAdded'), onRemoved: event('permissions.onRemoved') })

  // An extension's page asks this to know that it is in its popup (and not a tab), and sizes itself by it.
  if (!bridge.worker && chrome.extension?.getViews) {
    const mark = Symbol.for('orbit.view')
    Object.defineProperty(globalThis, mark, { value: bridge.view })
    const views = (globalThis as any)[kept] ?? (() => [])
    delete (globalThis as any)[kept]
    chrome.extension.getViews = (q?: { type?: string; tabId?: number; windowId?: number }): Window[] => {
      const { type, ...rest } = q ?? {}
      const all = new Set<any>(views(rest))
      if (rest.tabId === undefined && rest.windowId === undefined) all.add(globalThis)
      return [...all].filter((w) => !type || (w[mark] ?? 'tab') === type)
    }
  }

  // Electron refuses pages the manifest does not name. Where you pressed the extension's button ("activeTab"), or
  // allowed the site later, Orbit runs the script itself.
  if (chrome.scripting && has('scripting')) {
    const refused = /cannot access|must request permission|cannot be scripted/i
    const orElse = (name: string, fallback: (d: any) => Promise<unknown>) => {
      const native = chrome.scripting[name]?.bind(chrome.scripting)
      if (!native) return
      chrome.scripting[name] = (...all: unknown[]) => {
        const [[d], cb] = split(all)
        return settle(() => native(d).catch((e: Error) => {
          if (!refused.test(e?.message)) throw e
          return fallback(d)
        }), cb)
      }
    }
    const direct = (name: string, ...args: unknown[]) => call(name)(...args) as Promise<unknown>
    orElse('executeScript', (d) => direct('orbit.executeScript', { target: d.target, files: d.files, func: d.func && String(d.func), args: d.args, world: d.world }))
    orElse('insertCSS', (d) => direct('orbit.insertCSS', d))
    orElse('removeCSS', (d) => direct('orbit.removeCSS', d))

    // Messages to and from those scripts.
    const said = chrome.runtime.onMessage
    const heard = new Set<(...a: any[]) => unknown>()
    const add = said.addListener.bind(said)
    const drop = said.removeListener.bind(said)
    said.addListener = (cb: (...a: any[]) => unknown) => { heard.add(cb); add(cb) }
    said.removeListener = (cb: (...a: any[]) => unknown) => { heard.delete(cb); drop(cb) }
    bridge.listen('orbit.message', (id, msg, sender) => {
      let done = false
      let later = false
      const answer = (v?: unknown) => {
        if (done) return
        done = true
        void bridge.invoke('orbit.reply', [id, true, v])
      }
      for (const cb of [...heard]) {
        try {
          const r = cb(msg, sender, answer) as any
          if (r === true) later = true
          else if (typeof r?.then === 'function') { later = true; r.then(answer, () => answer()) }
        } catch (e) { console.error(e) }
      }
      if (!later && !done) void bridge.invoke('orbit.reply', [id, false])
    })
    const tell = tabs.sendMessage.bind(tabs)
    tabs.sendMessage = (...all: unknown[]) => {
      const [args, cb] = split(all)
      return settle(() => tell(...args).catch((e: Error) => {
        const to = args[2] as { frameId?: number; documentId?: string } | undefined
        if (!/receiving end does not exist/i.test(e?.message) || to?.frameId || to?.documentId) throw e
        return bridge.invoke('orbit.sendToTab', args.slice(0, 2)).then((r) => { if (r.error !== undefined) throw e; return r.value })
      }), cb)
    }
  }

  chrome.runtime.openOptionsPage = call('runtime.openOptionsPage')
  commands.getAll = call('commands.getAll')
  if (has('contextMenus')) {
    contextMenus.update = call('contextMenus.update', (id, { onclick: _, ...props }) => [id, props])
    contextMenus.ACTION_MENU_TOP_LEVEL_LIMIT = 6
    contextMenus.ContextType = Object.fromEntries(['all', 'page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'launcher', 'browser_action', 'page_action', 'action'].map((c) => [c.toUpperCase(), c]))
    contextMenus.ItemType = { NORMAL: 'normal', CHECKBOX: 'checkbox', RADIO: 'radio', SEPARATOR: 'separator' }
  }
  if (has('downloads')) for (const n of ['download', 'search', 'cancel', 'pause', 'resume', 'open', 'show', 'showDefaultFolder', 'erase', 'removeFile']) downloads[n] = call(`downloads.${n}`)
  if (has('management') && chrome.management)
    Object.assign(chrome.management, { getAll: call('management.getAll'), get: call('management.get'), setEnabled: missing('management.setEnabled'), uninstall: missing('management.uninstall') })

  // Icons drawn by the extension are dropped by the library; send them as pictures.
  if (chrome.action) {
    const picture = async (d: ImageData): Promise<string> => {
      const c = new OffscreenCanvas(d.width, d.height)
      c.getContext('2d')!.putImageData(d, 0, 0)
      const bytes = new Uint8Array(await (await c.convertToBlob()).arrayBuffer())
      let s = ''
      for (const b of bytes) s += String.fromCharCode(b)
      return `data:image/png;base64,${btoa(s)}`
    }
    chrome.action.setIcon = call('browserAction.setIcon', async (details) => {
      const { imageData, ...rest } = details ?? {}
      if (!imageData) return [rest]
      if (imageData instanceof ImageData) return [{ ...rest, imageData: await picture(imageData) }]
      return [{ ...rest, imageData: Object.fromEntries(await Promise.all(Object.entries(imageData).map(async ([k, v]) => [k, await picture(v as ImageData)]))) }]
    })
  }
}
