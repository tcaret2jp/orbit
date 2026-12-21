// Chrome extensions: one ElectronChromeExtensions per app session, all loaded from one shared folder.
import { Menu, app, dialog, ipcMain, session as electronSession } from 'electron'
import type { Session } from 'electron'
import { mkdirSync, renameSync, rmSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { installChromeWebStore, installExtension, loadAllExtensions, uninstallExtension } from 'electron-chrome-web-store'
import { CH, type ExtensionInfo } from '../shared/ipc'
import { extensionIdFrom } from '../shared/logic'
import type { Orbit } from './orbit'

const STORE_URL = 'https://chromewebstore.google.com/'

// Sessions outlive the window (macOS keeps the app open), and ElectronChromeExtensions may only be
// created once per session, so this state is kept for the whole run and pointed at the current window.
let orbit: Orbit | undefined
const sessions = new Map<Session, { appId: string; ext: ElectronChromeExtensions }>()
let storeAutoUpdate = true
/** While a tab is being registered, the library selects it; that must not change what you see. */
let registering = false

function extensionsPath(): string {
  const dir = join(app.getPath('userData'), 'Extensions')
  mkdirSync(dir, { recursive: true })
  return dir
}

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

function prepareSession(session: Session, appId: string): void {
  if (sessions.has(session)) return
  const ext = new ElectronChromeExtensions({
    session,
    async createTab(details) {
      const o = orbit
      const id = o?.openTab(appId, details.url ?? STORE_URL, details.active !== false)
      const view = id ? o?.viewOf(id) : undefined
      if (!o || !view) throw new Error('Could not open the tab')
      return [view.webContents, o.win]
    },
    selectTab(wc) {
      if (registering || !orbit) return
      const id = orbit.viewIdOf(wc)
      if (id) orbit.goToView(id)
    },
    removeTab(wc) {
      const id = orbit?.viewIdOf(wc)
      if (id && orbit?.state.tabs[id]) orbit.run({ type: 'closeTab', tabId: id })
    },
    async createWindow(details) {
      const o = orbit
      if (!o) throw new Error('No window')
      const urls = Array.isArray(details.url) ? details.url : details.url ? [details.url] : []
      for (const url of urls) o.openTab(appId, url)
      return o.win
    },
    // Orbit has one window shared by every app; an extension may not close it.
    removeWindow() {},
    async requestPermissions(extension, permissions) {
      const list = [...(permissions.permissions ?? []), ...(permissions.origins ?? [])]
      return confirm(`「${extension.name}」が追加の権限を求めています`, list.join(', ') || '（内容なし）')
    },
  })
  sessions.set(session, { appId, ext })
  void installChromeWebStore({
    session,
    extensionsPath: extensionsPath(),
    autoUpdate: storeAutoUpdate,
    beforeInstall: async (details) => {
      const ok = await confirm(
        `「${details.localizedName}」を追加しますか？`,
        `${describePermissions(details.manifest as chrome.runtime.Manifest)}\nすべてのアプリで使えるようになります。Chrome と同じには動かない拡張機能もあります。`,
        details.icon,
      )
      return { action: ok ? 'allow' : 'deny' }
    },
  }).catch((err) => console.error('Chrome Web Store setup failed', err))
  storeAutoUpdate = false
}

/**
 * Add an extension by Web Store id. It is downloaded to a holding folder first, so nothing loads
 * until you have seen what it asks for; then it moves to the shared folder and loads in every app.
 */
async function addById(id: string): Promise<void> {
  const all = [...sessions.keys()]
  if (!all.length) return
  const dir = extensionsPath()
  const pending = join(app.getPath('userData'), 'ExtensionsPending')
  mkdirSync(pending, { recursive: true })
  const probe = all[0]
  if (probe.extensions.getExtension(id)) return
  const ext = await installExtension(id, { session: probe, extensionsPath: pending })
  probe.extensions.removeExtension(id)
  const ok = await confirm(`「${ext.name}」を追加しますか？`, `${describePermissions(ext.manifest as chrome.runtime.Manifest)}\nすべてのアプリで使えるようになります。`)
  const from = join(pending, id)
  if (!ok) {
    rmSync(from, { recursive: true, force: true })
    return
  }
  rmSync(join(dir, id), { recursive: true, force: true })
  renameSync(from, join(dir, id))
  for (const s of all) await loadAllExtensions(s, dir).catch(() => {})
}

export function setupExtensions(o: Orbit): void {
  orbit = o
  const dir = extensionsPath()

  // The sidebar shows extension buttons with <browser-action-list>, which needs crx:// icons.
  ElectronChromeExtensions.handleCRXProtocol(electronSession.defaultSession)

  o.partitionHooks.push((session, appId) => prepareSession(session, appId))
  o.viewHooks.push((_viewId, view) => {
    const entry = sessions.get(view.webContents.session)
    if (!entry) return
    registering = true
    try {
      entry.ext.addTab(view.webContents, o.win)
    } finally {
      registering = false
    }
  })
  o.selectHooks.push((view) => {
    if (!view) return
    registering = true
    try {
      sessions.get(view.webContents.session)?.ext.selectTab(view.webContents)
    } finally {
      registering = false
    }
  })
  o.pageMenuExtras.push((wc, params) => sessions.get(wc.session)?.ext.getContextMenuItems(wc, params) ?? [])

  // An extension added from the store in one app shows up in all the others.
  let timer: NodeJS.Timeout | undefined
  let watcher: FSWatcher | undefined
  try {
    watcher = watch(dir, () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        for (const s of sessions.keys()) void loadAllExtensions(s, dir).catch(() => {})
        o.notifyExtensionsChanged()
      }, 1500)
    })
  } catch {
    // Watching is a nicety; extensions also load at the next start.
  }
  o.disposeHooks.push(() => {
    clearTimeout(timer)
    watcher?.close()
    if (orbit === o) orbit = undefined
  })

  const list = (): ExtensionInfo[] => {
    const seen = new Map<string, ExtensionInfo>()
    for (const s of sessions.keys()) {
      for (const e of s.extensions.getAllExtensions()) seen.set(e.id, { id: e.id, name: e.name, version: e.version })
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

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
      void (async () => {
        for (const s of sessions.keys()) await uninstallExtension(cmd.id, { session: s, extensionsPath: dir }).catch(() => {})
        o.notifyExtensionsChanged()
      })()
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
