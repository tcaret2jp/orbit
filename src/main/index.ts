import { BrowserWindow, app, session } from 'electron'
import { Orbit } from './orbit'
import { buildMenu } from './menu'
import { setupNotifications } from './notifications'

let orbit: Orbit | undefined

// For testing: keep data in another folder.
if (process.env.ORBIT_USER_DATA) app.setPath('userData', process.env.ORBIT_USER_DATA)

const ALLOWED = ['notifications', 'clipboard-sanitized-write', 'fullscreen', 'media', 'pointerLock']

function allowPermissions(): void {
  // Each app's login lives in its own partition. Allow what web apps commonly ask for.
  app.on('session-created', (s) => {
    s.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(ALLOWED.includes(permission))
    })
    s.setPermissionCheckHandler((_wc, permission) => ALLOWED.includes(permission))
  })
}

function start(): void {
  orbit = new Orbit()
  buildMenu(orbit)
  setupNotifications(orbit)
  selfTest(orbit)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  allowPermissions()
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

/** For screenshots in development: ORBIT_SELFTEST=split|peek|command opens that view after start. */
function selfTest(o: Orbit): void {
  const what = process.env.ORBIT_SELFTEST
  if (!what) return
  setTimeout(() => {
    if (what === 'split') o.run({ type: 'toggleSplit' })
    if (what === 'command') o.run({ type: 'openOverlay', mode: { kind: 'command', editUrl: false } })
    if (what === 'peek') {
      const id = o.activeViewId()
      const appId = id ? (o.state.apps[id] ? id : o.state.tabs[id]?.appId) : undefined
      if (appId) o.openPeek('https://example.com/', appId)
    }
  }, 5000)
}
