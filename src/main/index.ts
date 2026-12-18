import { BrowserWindow, app, session } from 'electron'
import { Orbit } from './orbit'
import { buildMenu } from './menu'
import { setupNotifications } from './notifications'
import { setupExtensions } from './extensions'

let orbit: Orbit | undefined

// For testing: keep data in another folder.
if (process.env.ORBIT_USER_DATA) app.setPath('userData', process.env.ORBIT_USER_DATA)

function start(): void {
  orbit = new Orbit()
  buildMenu(orbit)
  setupNotifications(orbit)
  setupExtensions(orbit)
  orbit.start()
  selfTest(orbit)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (orbit && !orbit.win.isDestroyed()) {
      if (orbit.win.isMinimized()) orbit.win.restore()
      orbit.win.focus()
    }
  })
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
    start()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) start()
    })
  })
  app.on('before-quit', () => orbit?.flush())
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

/** For screenshots in development: ORBIT_SELFTEST=split|peek|command|newtab|ext|settings opens that view after start. */
function selfTest(o: Orbit): void {
  const what = process.env.ORBIT_SELFTEST
  if (!what) return
  setTimeout(() => {
    if (what === 'split') o.run({ type: 'toggleSplit' })
    if (what === 'newtab') {
      // Click the first target=_blank link in the current view, as a user would.
      void o.currentWebContents()?.executeJavaScript(`document.querySelector('a[target=_blank]')?.click()`, true)
    }
    if (what === 'ext') o.run({ type: 'installExtension', idOrUrl: 'ddkjiahejlhfcafbddmgiahcphecmpfh' })
    if (what === 'settings') o.run({ type: 'openOverlay', mode: { kind: 'settings' } })
    if (what === 'space') o.run({ type: 'openOverlay', mode: { kind: 'editSpace', spaceId: o.state.activeSpaceId } })
    if (what === 'launch') { const id = Object.keys(o.state.apps)[0]; if (id) o.run({ type: 'selectView', viewId: id }) }
    // fly: point at the first satellite and launch it; flyrec: the same with the first recommendation.
    if (what === 'fly' || what === 'flyrec') {
      const js = (code: string) => o.win.webContents.executeJavaScript(code).catch(() => {})
      const sel = what === 'flyrec' ? '.sat-app.suggested' : '.sat-app'
      // Mark the very satellite pointed at, and click that one (fails loudly if there is none).
      void js(`(() => { const el = document.querySelector('${sel}'); if (!el) return console.error('selftest: no ${sel}'); el.setAttribute('data-selftest', ''); el.dispatchEvent(new MouseEvent('mouseenter')) })()`)
      setTimeout(() => void js(`document.querySelector('[data-selftest]')?.click()`), 2000)
    }
    if (what === 'command') o.run({ type: 'openOverlay', mode: { kind: 'command', editUrl: false } })
    if (what === 'peek') {
      const id = o.activeViewId()
      const appId = id ? (o.state.apps[id] ? id : o.state.tabs[id]?.appId) : undefined
      if (appId) o.openPeek('https://example.com/', appId)
    }
  }, 5000)
}
