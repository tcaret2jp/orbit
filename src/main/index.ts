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
    if (what === 'settings') o.run({ type: 'openSettings' })
    if (what === 'extensions') o.run({ type: 'openIn', url: 'chrome://extensions', target: { kind: 'newApp' } })
    if (what === 'float' || what === 'hidden') {
      const id = Object.keys(o.state.apps)[0]
      if (id) o.run({ type: 'selectView', viewId: id })
      o.run({ type: 'settings', patch: { sidebarHidden: true } })
      if (what === 'float') setTimeout(() => o.run({ type: 'floatSidebar', show: true }), 4500)
    }
    if (what === 'search' || what === 'where') {
      o.run({ type: 'openOverlay', mode: { kind: 'command', editUrl: false } })
      // Type a phrase into the command bar, as a user would.
      setTimeout(() => void o.overlayWebContents().executeJavaScript(`(() => { const i = document.querySelector('.command input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, 'iphone ケース'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`).catch(() => {}), 600)
      // where: press Enter on the first search, to get to "where to open".
      if (what === 'where') setTimeout(() => void o.overlayWebContents().executeJavaScript(`document.querySelector('.command input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`).catch(() => {}), 1600)
    }
    if (what === 'space') o.run({ type: 'openOverlay', mode: { kind: 'editSpace', spaceId: o.state.activeSpaceId } })
    if (what === 'empty') {
      // Leave the start screen, then go to the last space (empty in the test data): no planet, just its colour.
      const id = Object.keys(o.state.apps)[0]
      if (id) o.run({ type: 'selectView', viewId: id })
      setTimeout(() => o.run({ type: 'selectSpace', spaceId: o.state.spaces[o.state.spaces.length - 1].id }), 3000)
    }
    if (what === 'narrow') {
      // The smallest window with the widest sidebar: nothing may spill under the page.
      o.run({ type: 'settings', patch: { sidebarWidth: 440 } })
      o.win.setSize(640, 480)
      const id = Object.keys(o.state.apps)[0]
      if (id) o.run({ type: 'selectView', viewId: id })
    }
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
