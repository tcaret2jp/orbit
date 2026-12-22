// Chrome extensions: installing, loading, updating and removing them, the same in every app's session.
// What they can do once loaded is in extension-api.ts.
import { Menu, app, dialog, ipcMain, session as electronSession } from 'electron'
import type { Extension, Session } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { downloadExtension, installChromeWebStore, loadAllExtensions } from 'electron-chrome-web-store'
import { CH, type ExtensionInfo } from '../shared/ipc'
import { compareExtensionVersions, extensionOf, loadReason, manifestText } from '../shared/extensions'
import { extensionIdFrom } from '../shared/logic'
import { ExtensionApi, viewTypeOf, type Granted } from './extension-api'
import type { Orbit } from './orbit'

const STORE_URL = 'https://chromewebstore.google.com/'
/** The first page of an app waits this long at most for its extensions. */
const READY_MS = 4000

interface Entry {
  appId: string
  ext: ElectronChromeExtensions
  api: ExtensionApi
  ready: Promise<void>
  /** Its app was removed: nothing runs in it until the app comes back. */
  gone: boolean
}

// Sessions outlive the window (macOS keeps the app open), and ElectronChromeExtensions may only be
// created once per session, so this state is kept for the whole run and pointed at the current window.
let orbit: Orbit | undefined
const sessions = new Map<Session, Entry>()
let storeAutoUpdate = true
/** Extensions you are adding right now, and the session you add them in. */
const choosing = new Map<string, Session>()

function extensionsPath(): string {
  const dir = join(app.getPath('userData'), 'Extensions')
  mkdirSync(dir, { recursive: true })
  return dir
}

// ---------- which version each app's login has seen ----------

/** A small file in the data folder, read once. */
function jsonFile<T extends object>(name: string): { get(): T; save(): boolean } {
  let now: T | undefined
  const file = () => join(app.getPath('userData'), name)
  return {
    get() {
      if (now) return now
      try {
        const raw = JSON.parse(readFileSync(file(), 'utf8'))
        now = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as T) : ({} as T)
      } catch {
        now = {} as T
      }
      return now
    },
    save() {
      try {
        writeFileSync(`${file()}.tmp`, JSON.stringify(this.get()))
        renameSync(`${file()}.tmp`, file())
        return true
      } catch (e) {
        console.error(`Orbit: could not save ${name}`, e)
        return false
      }
    },
  }
}

const seen = jsonFile<Record<string, Record<string, string>>>('extensions-seen.json')
/** What you allowed an extension when it asked later on: once, for all apps. */
const granted = jsonFile<Record<string, Granted>>('extensions-granted.json')

// ---------- asking ----------

function parentWindow() {
  return orbit && !orbit.win.isDestroyed() ? orbit.win : undefined
}

async function confirm(message: string, detail: string, icon?: Electron.NativeImage, ok = '許可'): Promise<boolean> {
  const win = parentWindow()
  const opts = { type: 'question' as const, buttons: [ok, 'キャンセル'], defaultId: 1, cancelId: 1, message, detail, icon }
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return response === 0
}

function describePermissions(manifest: chrome.runtime.Manifest | undefined): string {
  const perms = [...((manifest?.permissions as string[] | undefined) ?? []), ...((manifest?.host_permissions as string[] | undefined) ?? [])]
  return perms.length ? `求める権限：${perms.join(', ')}` : '特別な権限は求めていません。'
}

// ---------- one app's session ----------

function prepareSession(session: Session, appId: string): void {
  const known = sessions.get(session)
  if (known) {
    // The app came back (from another computer, by sync).
    if (known.gone) known.ready = loadAllExtensions(session, extensionsPath()).then(() => {}, (e) => console.error('Orbit: could not load the extensions again', e))
    known.gone = false
    return
  }
  const preload = join(__dirname, '../preload/extension.js')
  const register = (when: string) => {
    for (const type of ['frame', 'service-worker'] as const) session.registerPreloadScript({ id: `orbit-extension-${when}-${type}`, type, filePath: preload })
  }
  // The same script before and after the library's own (see its first lines).
  register('before')
  let api: ExtensionApi
  const ext = new ElectronChromeExtensions({
    session,
    createTab: async (details) => api.createTab(details),
    // Selecting and closing tabs is done in extension-api.ts; the library only takes note of it.
    selectTab() {},
    removeTab() {},
    createWindow: async () => {
      throw new Error('Not used')
    },
    removeWindow() {},
    assignTabDetails: (details, wc) => ExtensionApi.details(details as never, wc),
  })
  register('after')
  api = new ExtensionApi(session, ext, {
    orbit: () => orbit,
    appId,
    grants: {
      get: (id) => granted.get()[id],
      set: (id, g) => {
        granted.get()[id] = g
        // The extension (and so you) must not take a permission for given back that returns at the next start.
        if (!granted.save()) throw new Error('The permissions could not be saved.')
      },
    },
    ask: (x, wanted) => confirm(`「${x.name}」が追加の権限を求めています`, wanted.join(', ') || '（内容なし）'),
  })
  api.onTold = (id) => {
    const x = session.extensions.getExtension(id)
    if (!x) return
    ;(seen.get()[appId] ??= {})[id] = x.version
    seen.save()
  }

  session.extensions.on('extension-loaded', (_e, x) => {
    // It was still loading when its app was removed.
    if (sessions.get(session)?.gone) return session.extensions.removeExtension(x.id)
    const chosen = choosing.get(x.id) === session
    if (chosen) choosing.delete(x.id)
    const before = seen.get()[appId]?.[x.id]
    api.loaded(x.id, loadReason(before, x.version), before, chosen)
    // Its background script hears about it when it runs, so run it.
    if (x.manifest.background?.service_worker) void session.serviceWorkers.startWorkerForScope(x.url).catch((e) => console.error(`Orbit: could not start ${x.name}`, e))
    orbit?.notifyExtensionsChanged()
    void spread(session, x)
  })
  session.extensions.on('extension-unloaded', (_e, x) => {
    api.unloaded(x.id)
    orbit?.notifyExtensionsChanged()
    // Removed on the store's page: its folder goes too, sooner or later, and then it leaves the other apps.
    // (An update loads it again instead.)
    let tries = 0
    const look = () => {
      if (session.extensions.getExtension(x.id)) return
      if (!existsSync(join(extensionsPath(), x.id))) removeEverywhere(x.id)
      else if (++tries < 300) setTimeout(look, tries < 20 ? 1000 : 5000)
    }
    setTimeout(look, 1000)
  })

  const loading = installChromeWebStore({
    session,
    extensionsPath: extensionsPath(),
    autoUpdate: storeAutoUpdate,
    beforeInstall: async (details) => {
      const ok = await confirm(
        `「${details.localizedName}」を追加しますか？`,
        `${describePermissions(details.manifest as chrome.runtime.Manifest)}\nすべてのアプリで使えるようになります。Chrome と同じには動かない拡張機能もあります。`,
        details.icon,
      )
      if (ok) choosing.set(details.id, session)
      return { action: ok ? 'allow' : 'deny' }
    },
  }).catch((err) => console.error('Chrome Web Store setup failed', err))
  storeAutoUpdate = false
  sessions.set(session, { appId, ext, api, gone: false, ready: Promise.race([loading, new Promise<void>((r) => setTimeout(r, READY_MS))]) })
}

// ---------- the same extensions in every session ----------

/** An extension added or updated in one app: the others get the same version. */
async function spread(from: Session, x: Extension): Promise<void> {
  for (const s of sessions.keys()) {
    if (s === from || sessions.get(s)?.gone) continue
    const has = s.extensions.getExtension(x.id)
    if (has && (has.path === x.path || compareExtensionVersions(has.version, x.version) >= 0)) continue
    try {
      // Still starting: it loads what is in the folder by itself.
      if (!has) await sessions.get(s)?.ready
      if (sessions.get(s)?.gone || s.extensions.getExtension(x.id)?.version === x.version) continue
      if (has) s.extensions.removeExtension(x.id)
      await s.extensions.loadExtension(x.path)
    } catch (e) {
      console.error(`Orbit: could not load ${x.name} in ${sessions.get(s)?.appId}`, e)
    }
  }
}

/** Unload an extension from every app first, then delete it: files gone under a running extension break it. */
function removeEverywhere(id: string): void {
  for (const s of sessions.keys()) if (s.extensions.getExtension(id)) s.extensions.removeExtension(id)
  let failed: unknown
  try {
    rmSync(join(extensionsPath(), id), { recursive: true, force: true })
  } catch (e) {
    // It is unloaded, but its files would bring it back at the next start.
    console.error(`Orbit: could not delete the extension ${id}`, e)
    failed = e
  }
  if (granted.get()[id]) {
    delete granted.get()[id]
    granted.save()
  }
  let known = false
  for (const versions of Object.values(seen.get())) {
    if (versions[id] === undefined) continue
    known = true
    delete versions[id]
  }
  if (known) seen.save()
  const o = orbit
  if (!o) return
  for (const t of Object.values(o.state.tabs)) if (extensionOf(t.url) === id) o.run({ type: 'closeTab', tabId: t.id })
  const pinned = o.state.settings.pinnedExtensions
  if (pinned.includes(id)) o.run({ type: 'settings', patch: { pinnedExtensions: pinned.filter((x) => x !== id) } })
  o.notifyExtensionsChanged()
  if (failed && !o.win.isDestroyed()) void dialog.showMessageBox(o.win, { type: 'error', message: '拡張機能のファイルを消せませんでした', detail: `次に Orbit を開くと、また読み込まれることがあります。\n${String(failed)}` })
}

/** The extension's name in your language, else its own. */
function nameOf(dir: string, manifest: chrome.runtime.Manifest): string {
  const read = (locale: string | undefined) => {
    try {
      return locale ? JSON.parse(readFileSync(join(dir, '_locales', locale, 'messages.json'), 'utf8')) : {}
    } catch {
      return {}
    }
  }
  const own = manifestText(manifest.name, read(app.getLocale().split('-')[0]))
  return own.startsWith('__MSG_') ? manifestText(manifest.name, read(manifest.default_locale)) : own
}

/**
 * Add an extension by Web Store id. It is downloaded to a holding folder and only read there: nothing of it
 * runs until you have seen what it asks for. Then it moves to the shared folder and loads in every app.
 */
async function addById(id: string): Promise<void> {
  const o = orbit
  const login = o?.loginForNewTab()
  const session = [...sessions].find(([, e]) => e.appId === login)?.[0] ?? [...sessions].find(([, e]) => !e.gone)?.[0]
  if (!session || session.extensions.getExtension(id)) return
  const dir = extensionsPath()
  const pending = join(app.getPath('userData'), 'ExtensionsPending')
  rmSync(join(pending, id), { recursive: true, force: true })
  mkdirSync(pending, { recursive: true })
  try {
    const path = await downloadExtension(id, pending)
    const manifest = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8')) as chrome.runtime.Manifest
    if (manifest.manifest_version < 3) throw new Error('古い形式（Manifest V2）の拡張機能は使えません')
    if (!(await confirm(`「${nameOf(path, manifest)}」を追加しますか？`, `${describePermissions(manifest)}\nすべてのアプリで使えるようになります。`))) return
    rmSync(join(dir, id), { recursive: true, force: true })
    renameSync(join(pending, id), join(dir, id))
    choosing.set(id, session)
    await loadAllExtensions(session, dir)
    if (!session.extensions.getExtension(id)) throw new Error('読み込めませんでした')
  } finally {
    choosing.delete(id)
    rmSync(join(pending, id), { recursive: true, force: true })
  }
}

export function setupExtensions(o: Orbit): void {
  orbit = o

  // The sidebar shows extension buttons with <browser-action-list>, which needs crx:// icons.
  ElectronChromeExtensions.handleCRXProtocol(electronSession.defaultSession)

  o.partitionHooks.push((session, appId) => prepareSession(session, appId))
  o.forgetHooks.push((appId) => {
    for (const [s, entry] of sessions) {
      if (entry.appId !== appId) continue
      entry.gone = true
      for (const x of s.extensions.getAllExtensions()) s.extensions.removeExtension(x.id)
    }
  })
  o.beforeFirstLoad = async (session) => sessions.get(session)?.ready
  o.viewHooks.push((_viewId, view) => {
    const entry = sessions.get(view.webContents.session)
    entry?.api.track(entry.ext, view.webContents, o.win)
  })
  o.popupHooks.push((win) => sessions.get(win.webContents.session)?.api.adoptPagePopup(win))
  o.keyHooks.push((wc, input) => sessions.get(wc.session)?.api.key(input, Menu.getApplicationMenu()) ?? false)
  o.selectHooks.push((view) => {
    const entry = view && sessions.get(view.webContents.session)
    if (!entry) return
    entry.ext.selectTab(view.webContents)
    entry.api.selected(view.webContents)
  })
  o.pageMenuExtras.push((wc, params) => sessions.get(wc.session)?.ext.getContextMenuItems(wc, params) ?? [])
  o.disposeHooks.push(() => {
    for (const { api } of sessions.values()) api.dispose()
    if (orbit === o) orbit = undefined
  })

  const list = (): ExtensionInfo[] => {
    const all = new Map<string, ExtensionInfo>()
    for (const s of sessions.keys()) {
      for (const e of s.extensions.getAllExtensions()) all.set(e.id, { id: e.id, name: e.name, version: e.version })
    }
    return [...all.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  ipcMain.removeAllListeners('orbit:ext-view')
  ipcMain.on('orbit:ext-view', (e) => (e.returnValue = viewTypeOf(e.sender)))
  ipcMain.removeHandler(CH.extensions)
  ipcMain.handle(CH.extensions, (e) => (o.isOwnUi(e.sender) ? list() : []))

  const previous = o.extraCommands
  o.extraCommands = (cmd) => {
    if (cmd.type === 'installExtension') {
      const id = extensionIdFrom(cmd.idOrUrl)
      if (!id) {
        void dialog.showMessageBox(o.win, { type: 'warning', message: 'ウェブストアの URL か拡張機能の ID を入れてください' })
        return
      }
      void addById(id)
        .then(() => o.notifyExtensionsChanged())
        .catch((err) => dialog.showMessageBox(o.win, { type: 'error', message: '拡張機能を追加できませんでした', detail: String(err) }))
    } else if (cmd.type === 'removeExtension') {
      removeEverywhere(cmd.id)
    } else if (cmd.type === 'extensionMenu') {
      const name = list().find((e) => e.id === cmd.id)?.name ?? 'この拡張機能'
      const pinned = o.state.settings.pinnedExtensions
      const isPinned = pinned.includes(cmd.id)
      Menu.buildFromTemplate([
        { label: name, enabled: false },
        { type: 'separator' },
        {
          label: isPinned ? 'ピン留めを外す' : 'ピン留めする',
          click: () => o.run({ type: 'settings', patch: { pinnedExtensions: isPinned ? pinned.filter((id) => id !== cmd.id) : [...pinned, cmd.id] } }),
        },
        {
          label: '削除…',
          click: () =>
            void confirm(`「${name}」を削除しますか？`, 'すべてのアプリから削除します。', undefined, '削除').then((ok) => {
              if (ok) o.run({ type: 'removeExtension', id: cmd.id })
            }),
        },
        { type: 'separator' },
        { label: '拡張機能を管理…', click: () => o.run({ type: 'openSettings', page: 'extensions' }) },
      ]).popup({ window: o.win })
    } else if (cmd.type === 'openWebStore') {
      const appId = o.loginForNewTab()
      o.closeOverlay()
      if (appId) o.openTab(appId, STORE_URL)
    } else {
      previous(cmd)
    }
  }
}
