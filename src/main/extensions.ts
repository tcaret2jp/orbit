// Chrome extensions: one ElectronChromeExtensions per app session, all loaded from one shared folder.
import { app, dialog, ipcMain, session as electronSession } from 'electron'
import type { Session } from 'electron'
import { mkdirSync, watch } from 'node:fs'
import { join } from 'node:path'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { installChromeWebStore, installExtension, loadAllExtensions, uninstallExtension } from 'electron-chrome-web-store'
import { CH, type ExtensionInfo } from '../shared/ipc'
import { extensionIdFrom } from '../shared/logic'
import type { Orbit } from './orbit'

const STORE_URL = 'https://chromewebstore.google.com/'

export function setupExtensions(orbit: Orbit): void {
  const extensionsPath = join(app.getPath('userData'), 'Extensions')
  mkdirSync(extensionsPath, { recursive: true })
  const sessions = new Map<Session, { appId: string; ext: ElectronChromeExtensions }>()
  let first = true

  // The sidebar shows extension buttons with <browser-action-list>, which needs crx:// icons.
  ElectronChromeExtensions.handleCRXProtocol(electronSession.defaultSession)

  orbit.partitionHooks.push((session, appId) => {
    const ext = new ElectronChromeExtensions({
      session,
      async createTab(details) {
        const id = orbit.openTab(appId, details.url ?? STORE_URL, details.active !== false)
        const view = id ? orbit.viewOf(id) : undefined
        if (!view) throw new Error('Could not open the tab')
        return [view.webContents, orbit.win]
      },
      selectTab(wc) {
        const id = orbit.viewIdOf(wc)
        if (id) orbit.goToView(id)
      },
      removeTab(wc) {
        const id = orbit.viewIdOf(wc)
        if (id && orbit.state.tabs[id]) orbit.run({ type: 'closeTab', tabId: id })
      },
      async createWindow(details) {
        const urls = Array.isArray(details.url) ? details.url : details.url ? [details.url] : []
        for (const url of urls) orbit.openTab(appId, url)
        return orbit.win
      },
    })
    sessions.set(session, { appId, ext })
    void installChromeWebStore({
      session,
      extensionsPath,
      autoUpdate: first,
      beforeInstall: async (details) => {
        const { response } = await dialog.showMessageBox(orbit.win, {
          type: 'question',
          buttons: ['追加', 'キャンセル'],
          defaultId: 0,
          cancelId: 1,
          message: `「${details.localizedName}」を追加しますか？`,
          detail: 'すべてのアプリで使えるようになります。Chrome と同じには動かない拡張機能もあります。',
          icon: details.icon,
        })
        return { action: response === 0 ? 'allow' : 'deny' }
      },
    }).catch((err) => console.error('Chrome Web Store setup failed', err))
    first = false
  })

  orbit.viewHooks.push((_viewId, view) => {
    const entry = sessions.get(view.webContents.session)
    entry?.ext.addTab(view.webContents, orbit.win)
  })
  orbit.selectHooks.push((view) => {
    if (!view) return
    sessions.get(view.webContents.session)?.ext.selectTab(view.webContents)
  })
  orbit.pageMenuExtras.push((wc, params) => sessions.get(wc.session)?.ext.getContextMenuItems(wc, params) ?? [])

  // An extension added from the store in one app shows up in all the others.
  let timer: NodeJS.Timeout | undefined
  try {
    watch(extensionsPath, () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        for (const s of sessions.keys()) void loadAllExtensions(s, extensionsPath).catch(() => {})
      }, 1500)
    })
  } catch {
    // Watching is a nicety; extensions also load at the next start.
  }

  const list = (): ExtensionInfo[] => {
    const seen = new Map<string, ExtensionInfo>()
    for (const s of sessions.keys()) {
      for (const e of s.extensions.getAllExtensions()) seen.set(e.id, { id: e.id, name: e.name, version: e.version })
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  ipcMain.removeHandler(CH.extensions)
  ipcMain.handle(CH.extensions, (e) => (orbit.isOwnUi(e.sender) ? list() : []))

  const previous = orbit.extraCommands
  orbit.extraCommands = (cmd) => {
    if (cmd.type === 'installExtension') {
      const id = extensionIdFrom(cmd.idOrUrl)
      if (!id) {
        void dialog.showMessageBox(orbit.win, { type: 'warning', message: 'ウェブストアの URL か拡張機能の ID を入れてください' })
        return
      }
      void (async () => {
        try {
          for (const s of sessions.keys()) await installExtension(id, { session: s, extensionsPath })
          orbit.notifyExtensionsChanged()
        } catch (err) {
          void dialog.showMessageBox(orbit.win, { type: 'error', message: '拡張機能を追加できませんでした', detail: String(err) })
        }
      })()
    } else if (cmd.type === 'removeExtension') {
      void (async () => {
        for (const s of sessions.keys()) await uninstallExtension(cmd.id, { session: s, extensionsPath }).catch(() => {})
        orbit.notifyExtensionsChanged()
      })()
    } else if (cmd.type === 'openWebStore') {
      const id = orbit.activeViewId()
      const appId = id ? (orbit.state.apps[id] ? id : orbit.state.tabs[id]?.appId) : undefined
      orbit.closeOverlay()
      if (appId) orbit.openTab(appId, STORE_URL)
    } else {
      previous(cmd)
    }
  }
}
