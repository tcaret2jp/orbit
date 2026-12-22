import { BrowserWindow, WebContentsView, app, dialog, session } from 'electron'
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
import { isHtmlFile } from './browsers'
import { Orbit } from './orbit'
import { noteLaunch } from './launchlog'
import { buildMenu } from './menu'
import { setupNotifications } from './notifications'
import { setupExtensions } from './extensions'
import { checkInstall } from './install'
import { cancelSignIn, onAccountChange, accountInfo, setupAccount, signIn, signOut } from './account'
import { connectSync, deleteCloudData, removeDevice, renameDevice, syncNow } from './sync'
import { checkForUpdate, onUpdateChange, openReleasesPage, restartToUpdate, setupUpdater, updateInfo } from './updater'

let orbit: Orbit | undefined
/** Links that came before the window was ready (Orbit started by a clicked link). */
const early: string[] = []

/** Until the first link has come (or a moment has passed), coming to the front does not bring the window. */
let settled = false

/** A web link in the command line (Windows and Linux hand clicked links over this way). */
function linkIn(argv: string[]): string | undefined {
  return argv.slice(1).find((a) => /^https?:\/\//i.test(a))
}

/** Orbit is starting again after a reinstall (see install.ts): nothing may open meanwhile. */
let restarting = false

/** A link clicked in another app, with Orbit as the default browser: ask where it should open. */
function openLink(url: string): void {
  if (restarting) return
  if (orbit && !orbit.win.isDestroyed()) return orbit.askWhere(url)
  early.push(url)
  // On macOS Orbit keeps running after its window is closed. A link then makes Orbit again, hidden, and asks at
  // once (it used to wait until you clicked Orbit in the Dock). Before launch is done, start() picks it up.
  if (app.isReady()) start()
}

// macOS hands links over with this event, also the one that starts the app, so listen before it is ready.
app.on('will-finish-launching', () => {
  app.on('open-url', (e, url) => {
    e.preventDefault()
    const w = orbit && !orbit.win.isDestroyed() ? orbit.win : undefined
    noteLaunch(`open-url (window ${w ? (w.isVisible() ? 'shown' : 'hidden') : 'not there'}, focused ${w?.isFocused() ?? false})`)
    openLink(url)
  })
  // An HTML file opened with Orbit (it is listed as a browser for them): ask which browser shows it.
  app.on('open-file', (e, path) => {
    e.preventDefault()
    const url = pathToFileURL(path).href
    // Anything but an HTML file is not Orbit's to open (and must not start Orbit with no window).
    if (isHtmlFile(url)) openLink(url)
    else if (orbit && !orbit.win.isDestroyed()) orbit.win.show()
  })
})

// For testing: keep data in another folder.
if (process.env.ORBIT_USER_DATA) app.setPath('userData', process.env.ORBIT_USER_DATA)

function start(): void {
  const first = linkIn(process.argv)
  if (first && !orbit) early.push(first)
  // Started for a link: just the "where to open?" window, not the whole Orbit window.
  // (On macOS a clicked link usually comes just after start; the window then stays hidden as well, see Orbit.)
  orbit = new Orbit({ quiet: early.length > 0 })
  setTimeout(() => {
    settled = true
  }, 4000)
  buildMenu(orbit)
  setupNotifications(orbit)
  setupExtensions(orbit)
  connectUpdater(orbit)
  connectAccount(orbit)
  orbit.start()
  for (const url of early.splice(0)) orbit.askWhere(url)
  selfTest(orbit)
}

/** Show the updater's state in this window, and take its commands. */
function connectUpdater(o: Orbit): void {
  o.runtimeExtras.push(() => ({ update: updateInfo() }))
  const stop = onUpdateChange(() => o.refreshRuntime())
  o.disposeHooks.push(stop)
  const previous = o.extraCommands
  o.extraCommands = (cmd) => {
    if (cmd.type === 'checkUpdate') void checkForUpdate()
    else if (cmd.type === 'restartToUpdate') restartToUpdate()
    else if (cmd.type === 'openReleases') openReleasesPage()
    else previous(cmd)
  }
  // The setting is read from the saved state, which stays after the window is closed (macOS).
  setupUpdater(() => orbit?.state.settings.autoUpdate ?? true)
}

/** Your account and sync in this window: its state in the UI, its commands, and syncing this window's Orbit. */
function connectAccount(o: Orbit): void {
  if (!accountInfo().configured) return
  o.runtimeExtras.push(() => ({ account: accountInfo() }))
  o.disposeHooks.push(onAccountChange(() => o.refreshRuntime()))
  const previous = o.extraCommands
  o.extraCommands = (cmd) => {
    if (cmd.type === 'signIn') void signIn()
    else if (cmd.type === 'cancelSignIn') cancelSignIn()
    else if (cmd.type === 'signOut') void signOut()
    else if (cmd.type === 'syncNow') void syncNow()
    else if (cmd.type === 'renameDevice') void renameDevice(cmd.id, cmd.name)
    else if (cmd.type === 'removeDevice') void removeDevice(cmd.id)
    else if (cmd.type === 'deleteCloudData') {
      void dialog
        .showMessageBox(o.win, {
          type: 'warning',
          message: 'アカウントに保存した Orbit のデータを消しますか？',
          detail: 'スペース・アプリ・お気に入り・設定・閲覧履歴・デバイスの一覧が、アカウントから消えます。このコンピュータにあるものは残ります。ほかのコンピュータでログインしたままだと、そこからまた保存されます。',
          buttons: ['消す', 'キャンセル'],
          defaultId: 1,
          cancelId: 1,
        })
        .then(({ response }) => {
          if (response === 0) void deleteCloudData()
        })
    } else previous(cmd)
  }
  connectSync(o)
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else if (checkInstall()) {
  // A reinstalled Orbit (or one copied over from a dmg): it asks what to do with the old data, then starts again.
  restarting = true
} else {
  app.on('second-instance', (_e, argv) => {
    const link = linkIn(argv)
    if (link) return openLink(link)
    if (orbit && !orbit.win.isDestroyed()) {
      if (orbit.win.isMinimized()) orbit.win.restore()
      // It may be waiting hidden (started for a link).
      orbit.win.show()
      orbit.win.focus()
    }
  })
  app.whenReady().then(() => {
    noteLaunch('ready')
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
    start()
    void setupAccount().catch((e) => console.error('Orbit: could not set up the account', e))
    // ⌘Tab back to Orbit while its window waits hidden (after a link): bring the window, unless it is asking.
    // (A clicked link also brings Orbit to the front, just before the link itself: so wait a moment, and do
    // not bring the window if a link came meanwhile.)
    let bringing: ReturnType<typeof setTimeout> | undefined
    app.on('did-become-active', () => {
      noteLaunch('became active')
      orbit?.noteBecameActive()
      const at = Date.now()
      clearTimeout(bringing)
      bringing = setTimeout(() => {
        const o = orbit
        if (!o || o.win.isDestroyed() || !(settled || o.linksAsked) || o.asking || o.win.isVisible() || o.lastLinkAt >= at) return
        o.win.show()
      }, 400)
    })
    // Gone to another app (or "Hide Orbit") within that moment: leave it so.
    app.on('did-resign-active', () => clearTimeout(bringing))
    app.on('activate', () => {
      // Its own window, not any: an extension's or a page's small window may still be open.
      if (!orbit || orbit.win.isDestroyed()) start()
      // Started for a link, the window waited hidden: clicking Orbit in the Dock brings it.
      else if (!orbit.win.isVisible()) orbit.win.show()
    })
  })
  app.on('before-quit', () => orbit?.flush())
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

/** For screenshots in development: ORBIT_SELFTEST=split|peek|command|newtab|ext|settings opens that view after start. */
function selfTest(o: Orbit): void {
  // ORBIT_SHOT=/path/prefix: the window takes pictures of itself (no screen recording permission needed).
  // Development only: a packaged Orbit never writes pictures of your pages to disk.
  const shot = app.isPackaged ? undefined : process.env.ORBIT_SHOT
  if (shot) {
    // ORBIT_SHOT_AT=10,10.5 picks the moments (seconds after start); 6, 9 and 12 otherwise.
    const times = (process.env.ORBIT_SHOT_AT ?? '6,9,12').split(',').map((t) => Math.round(Number(t) * 1000)).filter((t) => t > 0)
    for (const at of times) {
      setTimeout(() => {
        if (o.win.isDestroyed()) return
        void o.win.webContents.capturePage().then((img) => writeFileSync(`${shot}-${at / 1000}s.png`, img.toPNG())).catch((e) => console.error('ORBIT_SHOT', e))
        // And each view in the window (pages, the overlay, the floating sidebar), on its own.
        o.win.contentView.children.forEach((v, i) => {
          if (v instanceof WebContentsView) void v.webContents.capturePage().then((img) => writeFileSync(`${shot}-${at / 1000}s-${i}.png`, img.toPNG())).catch((e) => console.error('ORBIT_SHOT', e))
        })
      }, at)
    }
  }
  const what = app.isPackaged ? undefined : process.env.ORBIT_SELFTEST
  if (!what) return
  setTimeout(() => {
    if (what === 'split') {
      // The first apps side by side.
      const [first, ...rest] = Object.keys(o.state.apps).slice(0, 3)
      if (first) o.run({ type: 'selectView', viewId: first })
      rest.forEach((view, i) => o.run({ type: 'join', view, target: first, index: i + 1 }))
    }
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
      setTimeout(() => void o.overlayWebContents().executeJavaScript(`(() => { const i = document.querySelector('.command input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify(process.env.ORBIT_SELFTEST_QUERY ?? 'iphone ケース')}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`).catch(() => {}), 600)
      // where: press Enter on the first search, to get to "where to open".
      if (what === 'where') setTimeout(() => void o.overlayWebContents().executeJavaScript(`document.querySelector('.command input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`).catch(() => {}), 1600)
    }
    if (what === 'site' || what === 'sitebar') {
      // The site controls on the first app (ORBIT_SELFTEST_APP=n for another): from the sidebar (site) or the top bar (sitebar).
      const id = Object.keys(o.state.apps)[Number(process.env.ORBIT_SELFTEST_APP ?? 0)]
      if (id) o.run({ type: 'selectView', viewId: id })
      if (what === 'sitebar') o.run({ type: 'settings', patch: { sidebarHidden: true } })
      setTimeout(() => {
        const sel = what === 'site' ? '.urlbar .site-controls' : '.windowbar .site-controls'
        void o.win.webContents.executeJavaScript(`document.querySelector('${sel}')?.click()`, true).catch(() => {})
      }, 6000)
    }
    if (what === 'space') o.run({ type: 'openOverlay', mode: { kind: 'editSpace', spaceId: o.state.activeSpaceId } })
    if (what === 'picker' || what === 'picked') o.askWhere('https://example.com/article?id=1')
    // Press "2" in the window (the second app): it opens there and the window goes away.
    if (what === 'picked')
      setTimeout(() => {
        const w = BrowserWindow.getAllWindows().find((b) => b !== o.win)
        void w?.webContents.executeJavaScript(`document.querySelector('.pk')?.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }))`).catch(() => {})
      }, 4000)
    if (what === 'suggest') setTimeout(() => void o.win.webContents.executeJavaScript(`document.querySelector('.sat-app.suggested')?.click()`).catch(() => {}), 4000)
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
