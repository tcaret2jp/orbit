// Chrome extensions in the real Orbit: npm run test:ext (needs a screen, and `npm run build` first).
// With --online it also installs an extension from the Web Store.
import { launch, sleep, WEB } from './driver.mjs'

let failed = 0
async function check(name, f) {
  try {
    const r = await f()
    if (r !== true) throw new Error(`got ${JSON.stringify(r)}`)
    console.log(`  ok    ${name}`)
  } catch (e) {
    failed++
    console.log(`  FAIL  ${name}: ${e.message.split('\n')[0]}`)
  }
}

let o = await launch({ apps: 2 })
const id = o.ids[0]
const page = (name) => (t) => t.type === 'page' && t.url.startsWith(`chrome-extension://${id}/${name}.html`)
const opened = (name) => o.until(name, async () => (await o.targets()).some(page(name)))
/** The worker of the app whose tabs include `path` (each app's session runs its own). */
const sw = async (app, code) => {
  for (const t of (await o.targets()).filter((x) => x.type === 'service_worker' && x.url.includes(id))) {
    const mine = await o.at((x) => x.id === t.id, `chrome.tabs.query({}).then((l) => l.some((t) => t.url.includes('/${app}')))`)
    if (mine) return o.at((x) => x.id === t.id, code)
  }
  throw new Error(`no worker for ${app}`)
}
const tabs = async () => Object.values((await o.state()).state.tabs).map((t) => t.url)
const current = async () => { const { state } = await o.state(); return state.activeView[state.activeSpaceId] }
const windows = () => o.inMain(`return BrowserWindow.getAllWindows().map((w) => ({ id: w.id, shown: w.isVisible(), ...w.getBounds(), url: w.webContents.getURL() }))`)
const show = async (viewId) => { await o.cmd({ type: 'selectView', viewId }); await sleep(400) }

try {
  console.log('loading')
  await show('app1')
  await o.until('both apps', async () => (await o.targets()).filter((t) => t.type === 'service_worker').length === 2)
  await sleep(1500)
  await check('content scripts run on the very first page', () => o.at((t) => t.url === `${WEB}/app1`, `document.documentElement.dataset.fixture === 'yes'`))
  await check('onInstalled reaches every app', async () => (await Promise.all(['app1', 'app2'].map((a) => sw(a, `log.some((l) => l[0] === 'onInstalled' && l[1] === 'install')`)))).every(Boolean))
  await check('but no welcome tab opens by itself', async () => (await tabs()).length === 0)
  // The quiet time after loading is over for what follows.
  await sleep(14000)

  console.log('events')
  await check('hasListener and removeListener work', () => sw('app1', `(() => { const f = () => {}; const e = chrome.tabs.onUpdated; e.addListener(f); const a = e.hasListener(f); e.removeListener(f); return a && !e.hasListener(f) })()`))
  await check('missing APIs answer instead of throwing', () => sw('app1', `(async () => { chrome.tabGroups.onUpdated.addListener(() => {}); return (await chrome.bookmarks.getTree()).length === 1 && (await chrome.history.search({ text: '' })).length === 0 })()`))
  await check('browser has all that chrome has', async () => (await sw('app1', `typeof browser === 'undefined' || (browser === chrome && !!browser.commands.onCommand)`)) === true)
  await check('errors reach a callback as lastError', () => sw('app1', `new Promise((ok) => chrome.tabs.get(99999, () => ok(/No tab/.test(chrome.runtime.lastError?.message))))`))
  await check('and a promise as a rejection', () => sw('app1', `chrome.tabs.get(99999).then(() => false, (e) => e.message === 'No tab with id: 99999.')`))

  console.log('tabs')
  await check('a background tab does not become the active one', () => sw('app1', `(async () => { const t = await chrome.tabs.create({ url: '${WEB}/bg', active: false }); globalThis.bg = t.id; const [a] = await chrome.tabs.query({ active: true, currentWindow: true }); return !t.active && a.url.endsWith('/app1') })()`))
  await check('it is loaded', () => o.until('bg', () => sw('app1', `chrome.tabs.get(bg).then((t) => t.url === '${WEB}/bg' && t.status === 'complete')`)))
  await check('tabs.update({active}) goes to it', async () => { await sw('app1', `chrome.tabs.update(bg, { active: true }).then(() => 1)`); await sleep(300); const { state } = await o.state(); return state.tabs[await current()]?.url === `${WEB}/bg` })
  await check('tabs.update({url}) navigates it', async () => { await sw('app1', `chrome.tabs.update(bg, { url: '${WEB}/moved' }).then(() => 1)`); return o.until('moved', async () => (await tabs()).includes(`${WEB}/moved`)) })
  await check('tabs.remove closes it, told once', async () => { await sw('app1', `chrome.tabs.remove(bg).then(() => 1)`); await sleep(500); return (await tabs()).length === 0 && (await sw('app1', `log.filter((l) => l[0] === 'tabs.onRemoved' && l[1] === bg).length === 1`)) })
  await check('an app cannot be closed', async () => { await sw('app1', `chrome.tabs.query({}).then((l) => chrome.tabs.remove(l[0].id)).then(() => 1)`); await sleep(300); return !!(await o.state()).state.apps.app1 && (await sw('app1', `chrome.tabs.query({}).then((l) => l.length === 1)`)) })
  await check('an app out of sight opens tabs without taking you there', async () => { await sw('app2', `chrome.tabs.create({ url: '${WEB}/quiet2' }).then(() => 1)`); await sleep(500); const ok = (await current()) === 'app1'; await sw('app2', `chrome.tabs.query({ url: '*://*/quiet2' }).then((l) => chrome.tabs.remove(l[0].id)).then(() => 1)`); return ok })
  await check('file: URLs are refused', () => sw('app1', `chrome.tabs.create({ url: 'file:///etc/passwd' }).then(() => false, () => true)`))
  await check('captureVisibleTab gives a picture', () => sw('app1', `chrome.tabs.captureVisibleTab().then((d) => d.startsWith('data:image/png;base64,') && d.length > 500)`))

  console.log('extension pages')
  await check('the options page opens', async () => { await sw('app1', `chrome.runtime.openOptionsPage().then(() => 1)`); return opened('options') })
  await check('getCurrent is the page asking', () => o.at(page('options'), `chrome.tabs.getCurrent().then((t) => t.url === location.href)`))
  await check('its _blank link opens another of its pages', async () => { await o.at(page('options'), `document.getElementById('link').click()`); return opened('other') })
  await check('it is not opened twice', async () => { await sw('app1', `chrome.runtime.openOptionsPage().then(() => 1)`); await sleep(500); return (await tabs()).filter((u) => u.includes('options')).length === 1 })
  await check('a web page may not open one', async () => { const n = (await tabs()).length; await o.at((t) => t.url === `${WEB}/app1`, `void window.open('chrome-extension://${id}/panel.html')`); await sleep(500); return (await tabs()).length === n })
  await check('its messages carry its tab', () => o.at(page('options'), `chrome.runtime.sendMessage('hi').then((r) => r === 'pong')`))
  await check('extension pages stay out of the history', async () => !JSON.stringify(await o.ui(`window.orbit.suggest('chrome-extension').then((x) => JSON.parse(JSON.stringify(x.filter((s) => s.kind === 'history'))))`)).includes(id))
  for (const t of Object.keys((await o.state()).state.tabs)) await o.cmd({ type: 'closeTab', tabId: t })
  await show('app1')

  console.log('windows')
  await check('windows.create makes a real window', async () => { const w = await sw('app1', `chrome.windows.create({ type: 'popup', url: 'other.html', width: 420, height: 360 }).then((w) => { globalThis.win = w.id; return { type: w.type, tabs: w.tabs.length } })`); const real = await o.until('its page', async () => (await windows()).find((x) => x.url.includes('other.html'))); return w.type === 'popup' && w.tabs === 1 && real?.shown && Math.abs(real.width - 420) < 5 })
  await check("Orbit's extension buttons stay meanwhile", async () => { await o.cmd({ type: 'settings', patch: { pinnedExtensions: [] } }); await sleep(200); await o.cmd({ type: 'settings', patch: { pinnedExtensions: [id] } }); await sw('app1', `chrome.action.setBadgeText({ text: '7' }).then(() => 1)`); return o.until('button', () => o.ui(`document.querySelector('button.ext-action .badge')?.textContent === '7'`)) })
  await check('its page finds its own window and tab', () => o.at(page('other'), `(async () => { const w = await chrome.windows.getCurrent(); const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); const me = await chrome.tabs.getCurrent(); return w.type === 'popup' && t.id === me.id && t.windowId === w.id })()`))
  await check('windows.update moves and focuses it', async () => { await sw('app1', `chrome.windows.update(win, { width: 500, focused: true }).then(() => 1)`); await sleep(300); return (await windows()).some((x) => x.url.includes('other.html') && Math.abs(x.width - 500) < 5) })
  await check('a web link in it opens in Orbit', async () => { await o.at(page('other'), `document.getElementById('web').click()`); return o.until('tab', async () => (await tabs()).includes(`${WEB}/from-other`)) })
  await check('windows.remove closes it, told once', async () => { await sw('app1', `chrome.windows.remove(win).then(() => 1)`); await sleep(500); return (await windows()).length === 1 && (await sw('app1', `log.filter((l) => l[0] === 'windows.onRemoved' && l[1] === win).length === 1`)) })
  await check("Orbit's window cannot be closed", async () => { await sw('app1', `chrome.windows.getCurrent().then((w) => chrome.windows.remove(w.id)).then(() => 1)`); await sleep(300); return (await windows()).length === 1 && (await sw('app1', `chrome.windows.getCurrent().then((w) => w.type === 'normal')`)) })
  await check('launchWebAuthFlow comes back with the address', () => sw('app1', `chrome.identity.launchWebAuthFlow({ interactive: true, url: '${WEB}/auth?to=' + encodeURIComponent(chrome.identity.getRedirectURL('done') + '#token=1') }).then((u) => u.endsWith('.chromiumapp.org/done#token=1'))`))

  console.log('button')
  await show('app1')
  const press = () => o.ui(`document.querySelector('button.ext-action').click()`)
  await check('the popup shows at its size', async () => { await press(); await opened('popup'); await sleep(900); const w = (await windows()).find((x) => x.url.includes('popup.html')); return (w?.shown && w.width >= 300 && w.height >= 200) || w })
  await check('it sees the page behind it', () => o.at(page('popup'), `chrome.tabs.query({ active: true, currentWindow: true }).then((l) => l.length === 1 && l[0].url === '${WEB}/app1')`))
  await check('a link in it opens a tab', async () => { await o.at(page('popup'), `document.getElementById('web').click()`); return o.until('tab', async () => (await tabs()).includes(`${WEB}/from-popup`)) })
  await check('a drawn icon is kept', () => sw('app1', `chrome.action.setIcon({ imageData: new ImageData(16, 16) }).then(() => true)`))
  await o.inMain(`BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('popup.html')).forEach((w) => w.destroy()); return 1`)
  await show('app1'); await sleep(400)
  await check('the side panel opens from the button', async () => { await sw('app1', `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).then(() => 1)`); await press(); return o.until('the panel', () => o.inMain(`return BrowserWindow.getAllWindows()[0].contentView.children.some((v) => v.webContents?.getURL().includes('panel.html') && v.getBounds().width > 300)`)) })
  await check('it goes away with its app', async () => { await show('app2'); const gone = await o.inMain(`return !BrowserWindow.getAllWindows()[0].contentView.children.some((v) => v.webContents?.getURL().includes('panel.html'))`); await show('app1'); return gone })
  await check('a wrong panel path is refused, and Orbit goes on', async () => { const no = await sw('app1', `chrome.sidePanel.setOptions({ path: 'https://example.com/x' }).then(() => false, () => true)`); await show('app2'); await show('app1'); return no })
  await check('and closes from the button', async () => { await press(); await sleep(500); return !(await o.targets()).some(page('panel')) })
  await check('a shortcut reaches the extension', async () => { await o.inMain(`const w = webContents.getAllWebContents().find((w) => w.getURL() === '${WEB}/app1'); w.focus(); w.sendInputEvent({ type: 'keyDown', keyCode: 'Y', modifiers: ['${process.platform === 'darwin' ? 'meta' : 'control'}', 'shift'] }); return 1`); await sleep(500); return sw('app1', `log.some((l) => l[0] === 'commands.onCommand' && l[1] === 'do-it')`) })
  await check('cookies of its sites are there', async () => { await o.inMain(`await session.fromPartition('persist:app-app1').cookies.set({ url: '${WEB}', name: 'login', value: 'secret' }); return 1`); return sw('app1', `chrome.cookies.getAll({}).then((l) => l.some((c) => c.value === 'secret'))`) })
  await check('getViews finds its other pages', async () => { await sw('app1', `chrome.runtime.openOptionsPage().then(() => 1)`); await opened('options'); await sleep(400); return o.at(page('options'), `chrome.extension.getViews().includes(window) && chrome.extension.getViews({ type: 'popup' }).length === 0`) })
  await show('app1')
  await check('downloads.download saves a file', async () => { await o.inMain(`app.setPath('downloads', ${JSON.stringify(o.dir)}); return 1`); return sw('app1', `(async () => { const id = await chrome.downloads.download({ url: '${WEB}/file.txt', filename: 'a/got.html' }); for (let i = 0; i < 30; i++) { const [d] = await chrome.downloads.search({ id }); if (d.state === 'complete') return d.filename.endsWith('got.html') && d.exists; await new Promise((r) => setTimeout(r, 100)) } return false })()`) })

  console.log('restart, update, remove')
  const dir = o.dir
  await o.stop(false)
  o = await launch({ keep: dir })
  await show('app1'); await sleep(3500)
  await check('a restart is a start, not an install', () => sw('app1', `!log.some((l) => l[0] === 'onInstalled')`))
  await check('removing it unloads it everywhere', async () => { await o.cmd({ type: 'removeExtension', id }); await sleep(1500); return !(await o.targets()).some((t) => t.url.includes(id)) && (await o.state()).state.settings.pinnedExtensions.length === 0 })

  if (process.argv.includes('--online')) {
    console.log('Web Store')
    await o.inMain(`process.mainModule.require('electron').dialog.showMessageBox = async () => ({ response: 0 }); return 1`)
    const tick = 'diankknpkndanachmlckaikddgcehkod'
    await o.cmd({ type: 'installExtension', idOrUrl: tick })
    await check('an extension from the store opens its page once, in front', async () => { await o.until('options', async () => (await tabs()).some((u) => u.includes(tick)), 40000); await sleep(3000); const { state } = await o.state(); return (await tabs()).filter((u) => u.includes(tick)).length === 1 && !!state.tabs[await current()]?.url.includes(tick) })
    await check('it runs in every app', async () => (await o.targets()).filter((t) => t.type === 'service_worker' && t.url.includes(tick)).length === 2)
  }
} catch (e) {
  failed++
  console.log('  FAIL ', e)
}

await o.stop(true)
const { fileURLToPath } = await import('node:url')
const limited = fileURLToPath(new URL('./limited', import.meta.url))
const fs = await import('node:fs')
o = await launch({ apps: 2, extensions: [{ from: limited, change: (m) => m }] })
try {
  console.log('an extension with few permissions')
  const [lim] = o.ids
  await show('app1'); await sleep(16500)
  const w = async (code) => {
    for (const t of (await o.targets()).filter((x) => x.type === 'service_worker' && x.url.includes(lim))) {
      const c = (x) => x.id === t.id
      // Without permission it cannot tell its app by the address: the one whose main tab is in front of us can.
      const session = await o.at(c, `chrome.tabs.query({}).then((l) => l[0]?.id)`)
      if (session === await o.inMain(`return webContents.getAllWebContents().find((x) => x.getURL().startsWith('${WEB}/app1'))?.id`)) return o.at(c, code)
    }
    throw new Error('no worker')
  }
  const tab = `(await chrome.tabs.query({ active: true, currentWindow: true }))[0]`
  const refused = (code) => w(`(async () => { try { ${code}; return 'allowed' } catch (e) { return true } })()`)
  await check('it is not told which page is open', () => w(`(async () => { const t = ${tab}; const [x] = (await chrome.windows.getCurrent({ populate: true })).tabs ?? []; return t.id > 0 && !('url' in t) && !('title' in t) && !x?.url })()`))
  await check('nor can it find out by asking for one', () => w(`chrome.tabs.query({ url: 'http://127.0.0.1/*' }).then((l) => l.length === 0)`))
  await check('nor from events', () => w(`!JSON.stringify(log).includes('127.0.0.1')`))
  await check('it cannot take pictures of a page', () => refused(`await chrome.tabs.captureVisibleTab()`))
  await check('or run scripts in it', () => refused(`await chrome.scripting.executeScript({ target: { tabId: (${tab}).id }, func: () => 1 })`))
  await check('nor read cookies', async () => { await o.inMain(`await session.fromPartition('persist:app-app1').cookies.set({ url: '${WEB}', name: 'login', value: 'secret' }); return 1`); return refused(`await new Promise((ok, no) => chrome.cookies.getAll({}, (l) => (l?.length ? ok() : no())))`) })
  await o.ui(`document.querySelector('button.ext-action').click()`); await sleep(500)
  await check('pressing its button gives it the page', () => w(`log.some((l) => l[0] === 'clicked' && l[1].url === '${WEB}/app1') && (async () => (${tab}).url === '${WEB}/app1')()`))
  await check('it runs a function there', () => w(`(async () => { const [r] = await chrome.scripting.executeScript({ target: { tabId: (${tab}).id }, func: (a) => a + document.title, args: ['t:'] }); return r.frameId === 0 && r.result === 't:/app1' })()`))
  await check('and a file, whose world stays', () => w(`(async () => { const target = { tabId: (${tab}).id }; await chrome.scripting.executeScript({ target, files: ['inject.js'] }); const [r] = await chrome.scripting.executeScript({ target, files: ['inject.js'] }); return r.result === 2 })()`))
  await check('files outside the extension are refused', () => refused(`await chrome.scripting.executeScript({ target: { tabId: (${tab}).id }, files: ['../../../state.json'] })`))
  await check('the page itself does not see that world', () => o.at((t) => t.url === `${WEB}/app1`, `typeof hits === 'undefined' && typeof __orbitLine === 'undefined'`))
  await check('its script and its worker talk', () => w(`(async () => { const id = (${tab}).id; const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => chrome.runtime.sendMessage({ hi: 1 }) }); return r.result?.got?.hi === 1 && log.some((l) => l[0] === 'message' && l[2] === chrome.runtime.id && l[3] === id) && (await chrome.tabs.sendMessage(id, 'yo')) === 'page heard yo' })()`))
  await check('styles go in and out', () => w(`(async () => { const target = { tabId: (${tab}).id }; const css = 'h1 { opacity: 0.5 }'; const see = async () => (await chrome.scripting.executeScript({ target, func: () => getComputedStyle(document.querySelector('h1')).opacity }))[0].result; await chrome.scripting.insertCSS({ target, css }); const a = await see(); await chrome.scripting.removeCSS({ target, css }); return a === '0.5' && (await see()) === '1' })()`))
  await check('and takes a picture', () => w(`chrome.tabs.captureVisibleTab().then((d) => d.startsWith('data:image/png'))`))
  await check('another site takes that back', async () => { await w(`(async () => { await chrome.tabs.update((${tab}).id, { url: 'http://localhost:47811/elsewhere' }); return 1 })()`); await sleep(900); const id = await o.inMain(`return webContents.getAllWebContents().find((x) => x.getURL().includes('localhost'))?.id`); const t = (await o.targets()).filter((x) => x.type === 'service_worker'); const all = await Promise.all(t.map((x) => o.at((y) => y.id === x.id, `chrome.scripting.executeScript({ target: { tabId: ${id} }, func: () => 1 }).then(() => false, () => true)`))); return !!id && all.every(Boolean) })
  await o.inMain(`await webContents.getAllWebContents().find((x) => x.getURL().includes('localhost')).loadURL('${WEB}/app1'); return 1`)
  await o.inMain(`process.mainModule.require('electron').dialog.showMessageBox = async () => ({ response: 0 }); return 1`)
  await check('a site it did not name cannot be asked for', () => refused(`await chrome.permissions.request({ origins: ['https://example.com/*'] })`))
  await check('a site you allow later stays allowed', () => w(`(async () => { const ok = await chrome.permissions.request({ origins: ['http://127.0.0.1/*'] }); const [r] = await chrome.scripting.executeScript({ target: { tabId: (${tab}).id }, func: () => 7 }); return ok && r.result === 7 && await chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] }) })()`))
  await check('and can be given back', () => w(`(async () => { await chrome.permissions.remove({ origins: ['http://127.0.0.1/*'] }); return !(await chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] })) })()`))

  console.log('downloads')
  const dl = `${o.dir}/dl`, out = `${o.dir}/out`
  fs.mkdirSync(dl); fs.mkdirSync(out); fs.symlinkSync(out, `${dl}/link`)
  await o.inMain(`app.setPath('downloads', ${JSON.stringify(dl)}); return 1`)
  await check('a link in the folder does not lead out of it', async () => { await refused(`await chrome.downloads.download({ url: '${WEB}/a.txt', filename: 'link/a.txt' })`); await sleep(500); return fs.readdirSync(out).length === 0 })
  await check('two requests for one address get a file each', () => w(`(async () => { const ids = await Promise.all([1, 2].map((n) => chrome.downloads.download({ url: '${WEB}/same.txt', filename: n + '.html' }))); for (let i = 0; i < 40; i++) { const l = (await chrome.downloads.search({})).filter((d) => ids.includes(d.id)); if (l.every((d) => d.state === 'complete')) return new Set(l.map((d) => d.filename)).size === 2; await new Promise((r) => setTimeout(r, 100)) } return false })()`))

  console.log('popup')
  await w(`chrome.action.setPopup({ popup: 'popup.html' }).then(() => 1)`)
  await o.ui(`document.querySelector('button.ext-action').click()`)
  await check('a popup knows it is one, and gets the width it sets', async () => { await sleep(1500); const p = (await windows()).find((x) => x.url.includes('popup.html')); return (p?.shown && p.width === 410) || p })
  await o.inMain(`BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('popup.html')).forEach((w) => w.destroy()); return 1`)

  console.log('an app that is removed')
  await check('its extensions stop', async () => {
    const before = (await o.targets()).filter((t) => t.type === 'service_worker').length
    await o.inMain(`const { Menu } = process.mainModule.require('electron'); const real = Menu.prototype.popup; Menu.prototype.popup = function () { this.items.find((i) => i.label === 'アプリを削除').click() }; globalThis.realPopup = real; return 1`)
    await o.cmd({ type: 'contextMenu', target: 'app', id: 'app1' })
    await o.inMain(`process.mainModule.require('electron').Menu.prototype.popup = realPopup; return 1`)
    await sleep(1000)
    return !(await o.state()).state.apps.app1 && before === 2 && (await o.targets()).filter((t) => t.type === 'service_worker').length === 1
  })
} catch (e) {
  failed++
  console.log('  FAIL ', e)
}
if (failed) console.log(o.output().split('\n').filter((l) => !/dbus|D-Bus|is unknown/.test(l)).slice(-40).join('\n'))
await o.stop(true)
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
