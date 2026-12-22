// Split View, moving things in the sidebar and folders in the real Orbit: npm run test:split (needs a screen, and
// `npm run build` first). SHOTS=<dir> saves a picture of the whole window at each step.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b) || a

let o = await launch({ apps: 6, extensions: [], spaces: [{ id: 'space2', name: 'Other', appIds: [], tabIds: [], color: '#f7d6dc' }] })
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })
let ui
const connectUi = async () => { ui = await o.open((t) => /renderer\/index\.html$/.test(t.url)) }

const space = async () => { const { state } = await o.state(); return state.spaces.find((s) => s.id === state.activeSpaceId) }
const short = (items) => items.map((x) => (typeof x === 'string' ? x.replace('app', '') : x.items ? `${x.name}${x.open ? '' : '-'}(${short(x.items)})` : `[${x.panes.map((p) => (p.view.startsWith('blank') ? '_' : p.view.replace('app', ''))).join(' ')}]`)).join(' ')
const rows = async () => short((await space()).layout)
const active = async () => { const { state } = await o.state(); return state.activeView[state.activeSpaceId] }
/** The pages in the window, left to right: which and where. */
const pages = () => o.inMain(`const w = BrowserWindow.getAllWindows()[0]; return w.contentView.children.filter((v) => v.getVisible() && v.webContents.getURL().startsWith('${WEB}')).map((v) => ({ page: v.webContents.getURL().split('/').pop(), ...v.getBounds() })).sort((a, b) => a.x - b.x)`)
const names = async () => (await pages()).map((p) => p.page.replace('app', ''))
const settle = () => sleep(350)

const box = (sel) => ui.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } })()`)
const spot = async (sel, fx = 0.5, fy = 0.5) => { const b = await o.until(sel, () => box(sel), 3000); return { x: b.x + b.w * fx, y: b.y + b.h * fy } }
const mouse = (type, p, extra = {}) => ui.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...extra })
const click = async (sel, extra) => { const p = await spot(sel); await mouse('mousePressed', p, extra); await mouse('mouseReleased', p, extra); await settle() }
/** Press on one place, go to another in steps, and let go (or `look` first). */
const drag = async (from, to, look) => {
  await mouse('mousePressed', from)
  for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', { x: from.x + ((to.x - from.x) * i) / 6, y: from.y + ((to.y - from.y) * i) / 6 }); await sleep(20) }
  if (look) { await sleep(200); await look() }
  await mouse('mouseReleased', to)
  await settle()
}
const row = (n) => `[data-item="app${n}"]`
const seg = (n) => `[data-seg="app${n}"]`
let n = 0
const shot = async (name) => {
  if (!shots) return
  const parts = await o.inMain(`const w = BrowserWindow.getAllWindows()[0]; const out = [{ x: 0, y: 0, png: (await w.webContents.capturePage()).toPNG().toString('base64') }]; for (const v of w.contentView.children) if (v.getVisible()) out.push({ ...v.getBounds(), png: (await v.webContents.capturePage()).toPNG().toString('base64') }); return out`)
  writeFileSync(join(shots, `${String(++n).padStart(2, '0')}-${name}.json`), JSON.stringify(parts))
}

try {
  await connectUi()
  await o.cmd({ type: 'selectView', viewId: 'app1' })
  await o.until('the page', async () => (await pages()).length === 1)
  await sleep(1500)

  console.log('panes')
  const page = async () => ({ x: (await pages())[0].x, w: (await pages())[0].width })
  await check('a row dragged over the page shows the gap first, then opens there', async () => {
    const one = await page()
    let during
    await drag(await spot(row(2)), { x: one.x + one.w * 0.9, y: 300 }, async () => { during = { pages: await pages(), gap: !!(await box('.pane.gap')) }; await shot('drag-over-page') })
    return same([during.gap, during.pages.length, during.pages[0].width < one.w * 0.6, await rows(), await names(), await active()], [true, 1, true, '[1 2] 3 4 5 6', ['1', '2'], 'app2'])
  })
  await check('dropped on the left it goes first', async () => { const p = await page(); await drag(await spot(row(3)), { x: p.x + 20, y: 300 }); return same([await rows(), await names()], ['[3 1 2] 4 5 6', ['3', '1', '2']]) })
  await shot('three')
  await check('bars sit right above their pages', async () => {
    const at = await pages()
    const bars = await ui.eval(`[...document.querySelectorAll('.pane')].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.width] })`)
    return at.every((p, i) => Math.abs(p.x - bars[i][0]) <= 1.5 && Math.abs(p.width - bars[i][1]) <= 1.5) || { at, bars }
  })
  await check('a segment takes you to its pane', async () => { await click(seg(1)); return same([await active(), await ui.eval(`document.querySelector('.pane.focus .pane-host') !== null && document.querySelectorAll('.pane.focus').length`)], ['app1', 1]) })
  await check('clicking into a page makes it the one you are in', async () => {
    const c = await o.open((t) => t.url === `${WEB}/app2`)
    for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: 40, y: 40, button: 'left', clickCount: 1 })
    c.close()
    await o.inMain(`BrowserWindow.getAllWindows()[0].contentView.children.find((v) => v.webContents.getURL().endsWith('/app2')).webContents.focus()`)
    await settle()
    return same([await active(), await ui.eval(`document.querySelector('.seg.focus')?.dataset.seg`)], ['app2', 'app2'])
  })
  await check('pointing at a page lights its segment', async () => {
    const c = await o.open((t) => t.url === `${WEB}/app3`)
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 50, y: 50 })
    c.close()
    return o.until('light', () => ui.eval(`document.querySelector('.seg.linked')?.dataset.seg === 'app3'`), 2000)
  })
  await check('the divider changes both widths, here and in the sidebar', async () => {
    const before = await pages()
    const g = await spot('.grip')
    await drag(g, { x: g.x + 90, y: g.y })
    const after = await pages()
    const segs = await ui.eval(`[...document.querySelectorAll('.seg')].map((e) => e.getBoundingClientRect().width)`)
    return same([after[0].width - before[0].width, after[1].width - before[1].width, after[2].width - before[2].width, segs[0] > segs[2]], [90, -90, 0, true])
  })
  await shot('widths')
  await check('double-click makes them even', async () => { const p = await spot('.grip'); for (const c of [1, 2]) { await mouse('mousePressed', p, { clickCount: c }); await mouse('mouseReleased', p, { clickCount: c }) } await settle(); const w = (await pages()).map((x) => x.width); return Math.max(...w) - Math.min(...w) <= 2 || w })
  await check('another row leaves it in the sidebar, a segment brings it all back', async () => {
    await click(row(5))
    const alone = [await names(), await rows()]
    await shot('resting')
    await click(seg(3))
    return same([alone, await names(), await active()], [[['5'], '[3 1 2] 4 5 6'], ['3', '1', '2'], 'app3'])
  })
  await check("an app's x puts it back as a row", async () => { await o.cmd({ type: 'closePane', view: 'app1' }); await settle(); return same([await rows(), await names()], ['[3 2] 1 4 5 6', ['3', '2']]) })

  console.log('an empty pane')
  const bar = (code) => o.at((t) => /overlay\.html/.test(t.url), code)
  const type = (text) => bar(`(() => { const i = document.querySelector('.command input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(text)}); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  const enter = () => bar(`document.querySelector('.command input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  await check('the button opens one with the command bar over it', async () => {
    await click('.pane.focus .pane-add')
    await o.until('results', () => bar(`document.querySelectorAll('.in-pane .result').length > 0`))
    const over = await bar(`(() => { const b = document.querySelector('.command').getBoundingClientRect(); return b.x + b.width / 2 })()`)
    const pane = await box('.pane.blank')
    await shot('empty-pane')
    return same([await rows(), Math.abs(over - (pane.x + pane.w / 2)) < 90], ['[3 _ 2] 1 4 5 6', true])
  })
  await check('closing the bar takes the empty pane away', async () => { await o.cmd({ type: 'closeOverlay' }); await settle(); return same([await rows(), await names()], ['[3 2] 1 4 5 6', ['3', '2']]) })
  await check('going to another space takes both away', async () => {
    await o.cmd({ type: 'addPane' }); await settle()
    await o.cmd({ type: 'selectSpace', spaceId: 'space2' }); await settle()
    const open = await o.inMain(`return BrowserWindow.getAllWindows()[0].contentView.children.some((v) => v.webContents.getURL().includes('overlay'))`)
    await o.cmd({ type: 'selectSpace', spaceId: 'space1' }); await settle()
    return same([open, await rows()], [false, '[3 2] 1 4 5 6'])
  })
  await check('an app picked by name goes in', async () => { await o.cmd({ type: 'addPane' }); await settle(); await type('App 6'); await sleep(300); await enter(); await settle(); return same([await rows(), (await names()).sort()], ['[3 6 2] 1 4 5', ['2', '3', '6']]) })
  await check('a URL opens there with the login beside it', async () => {
    await o.cmd({ type: 'addPane' }); await settle(); await type(`${WEB}/typed`); await sleep(400)
    await bar(`[...document.querySelectorAll('.result')].find((e) => e.textContent.includes('typed')).click()`)
    await o.until('it', async () => (await names()).includes('typed'))
    const { state } = await o.state()
    return same([(await pages()).length, state.apps[await active()]?.login, Object.keys(state.tabs).length], [4, 'app6', 0])
  })
  await check('four is the most', async () => { await o.cmd({ type: 'addPane' }); await settle(); return (await pages()).length === 4 && !(await box('.pane.blank')) })
  await shot('four')
  await check('other Split Views are offered first, and taken', async () => {
    await o.cmd({ type: 'closePane', view: await active() }); await o.cmd({ type: 'selectView', viewId: 'app1' }); await settle()
    await o.cmd({ type: 'addPane' }); await o.until('results', () => bar(`document.querySelectorAll('.in-pane .result').length > 0`))
    await sleep(200)
    await shot('other-groups')
    const first = await bar(`document.querySelector('.result').textContent.includes('切り替え')`)
    await enter(); await settle()
    return same([first, (await names()).length], [true, 3])
  })

  console.log('moving')
  await check('a row between two others', async () => { await drag(await spot(row(5)), await spot(row(1), 0.5, 0.05)); return /(^| )5 1( |$)/.test(await rows()) || rows() })
  await check('a segment out to a slot leaves the Split View', async () => { let mid; await drag(await spot(seg(6)), await spot(row(4), 0.5, 0.95), async () => { mid = await names(); await shot('segment-out') }); return same([mid, await names(), (await rows()).endsWith('4 6')], [['3', '2'], ['3', '2'], true]) })
  await check('onto the middle of a row: side by side', async () => { await drag(await spot(row(4)), await spot(row(1))); return same([(await rows()).includes('[1 4]'), await names()], [true, ['1', '4']]) })
  await check('by its dots, the whole Split View', async () => { const from = await spot('.group-row .handle'); await drag(from, await spot(row(6), 0.5, 0.95)); return (await rows()).endsWith('6 [3 2]') || rows() })
  await check('Esc while dragging changes nothing', async () => { const was = await rows(); const a = await spot(row(5)); await mouse('mousePressed', a); await mouse('mouseMoved', { x: a.x + 300, y: a.y }); await sleep(100); await ui.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`); await mouse('mouseReleased', { x: a.x + 300, y: a.y }); await settle(); return same([await rows(), (await names()).length, !!(await box('.pane.gap'))], [was, 2, false]) })
  await check('a favorite, and back', async () => { await drag(await spot(row(5)), await spot('.pin-box')); const fav = (await o.state()).state.favoriteIds; await drag(await spot('.tile'), await spot(row(6), 0.5, 0.05)); return same([fav, (await o.state()).state.favoriteIds, (await rows()).includes('5 6')], [['app5'], [], true]) })
  await check('a tab above the line becomes an app without loading again', async () => {
    await o.inMain(`const v = BrowserWindow.getAllWindows()[0].contentView.children.find((v) => v.webContents.getURL().endsWith('/app1')); await v.webContents.executeJavaScript("void window.open('${WEB}/opened')", true)`)
    const tab = await o.until('tab', async () => Object.keys((await o.state()).state.tabs)[0])
    await o.until('its page', () => o.at((t) => t.url === `${WEB}/opened`, 'window.mark = 1; true'))
    await drag(await spot(`[data-item="${tab}"]`), await spot(row(6), 0.5, 0.05))
    const { state } = await o.state()
    const kept = await o.at((t) => t.url === `${WEB}/opened`, 'window.mark')
    await o.at((t) => t.url === `${WEB}/opened`, `history.pushState(0, '', '/opened#on'); 1`); await settle()
    return same([state.apps[tab]?.login, Object.keys(state.tabs).length, kept, (await o.state()).runtime.views[tab].away], ['app1', 0, 1, true])
  })
  await check('a new tab with its login goes back to it when closed', async () => {
    const { state } = await o.state()
    const tab = Object.keys(state.apps).find((id) => state.apps[id].login && state.apps[id].url.endsWith('/opened'))
    await o.cmd({ type: 'selectView', viewId: tab }); await settle()
    await o.cmd({ type: 'openIn', url: `${WEB}/again`, target: { kind: 'app', appId: state.apps[tab].login } }); await settle()
    const [again] = Object.keys((await o.state()).state.tabs)
    await o.cmd({ type: 'closeTab', tabId: again }); await settle()
    const after = (await o.state()).state
    return same([!!again, Object.keys(after.tabs).length, after.activeView.space1], [true, 0, tab])
  })

  console.log('folders')
  await check('a new one is named straight away', async () => {
    await ui.eval(`document.querySelector('.space-name button[title="新しいフォルダ"]').click()`)
    await o.until('its name field', () => ui.eval(`document.activeElement?.closest('.folder') !== null`), 3000)
    await shot('naming')
    await ui.eval(`document.querySelector('.folder input').value = 'Work'`)
    await ui.eval(`document.querySelector('.folder input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
    await settle()
    return (await rows()).endsWith('Work()') || rows()
  })
  await check('rows and Split Views go in, indented', async () => {
    await drag(await spot(row(6)), await spot('.folder'))
    await drag(await spot('.group-row .handle'), await spot('.folder'))
    const [inside, outside] = [await box(row(6)), await box('.folder')]
    await shot('folder')
    return same([/Work\(6 \[\S+ \S+\]\)$/.test(await rows()), Math.round(inside.x - outside.x)], [true, 20]) === true || [await rows(), inside, outside]
  })
  await check('closed, it hides them but where you are', async () => {
    await click(row(6)); await click('.folder')
    const r = [!!(await box(row(6))), await ui.eval(`document.querySelectorAll('.folder-items > *').length`)]
    await shot('folder-closed')
    await click('.folder')
    return same([...r, await ui.eval(`document.querySelectorAll('.folder-items > *').length`)], [true, 1, 2])
  })

  console.log('remembering')
  await check('everything is there after starting again', async () => {
    await o.cmd({ type: 'selectView', viewId: (await space()).layout.flatMap((x) => x.items ?? [x]).find((x) => x.panes).panes[0].view }); await settle()
    const was = await rows()
    const at = (await names()).sort()
    await o.inMain(`setTimeout(() => app.quit(), 50)`)
    await sleep(1500)
    const { dir } = o
    await o.stop(false)
    o = await launch({ keep: dir, env: { ORBIT_FLOAT_HOLD: '1' } })
    await connectUi()
    const back = await rows()
    await o.cmd({ type: 'selectView', viewId: await active() })
    await o.until('pages', async () => (await pages()).length === at.length)
    await sleep(700)
    return same([back, (await names()).sort()], [was, at])
  })
  await check('with the sidebar hidden the panes stay, bars and all', async () => {
    await o.cmd({ type: 'toggleSidebar' }); await sleep(500)
    const at = await pages()
    const bars = await ui.eval(`[...document.querySelectorAll('.pane')].map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y + 36] })`)
    await shot('hidden-sidebar')
    return at.every((p, i) => Math.abs(p.x - bars[i][0]) <= 1.5 && Math.abs(p.y - bars[i][1]) <= 1.5) || { at, bars }
  })
  await check('a row dragged from the sidebar that slides in opens beside the page', async () => {
    const first = (await space()).layout.flatMap((x) => x.items ?? [x]).filter((x) => typeof x === 'string')
    await o.cmd({ type: 'selectView', viewId: first[0] }); await settle()
    await o.cmd({ type: 'floatSidebar', show: true }); await sleep(700)
    const main = ui
    ui = await o.open((t) => t.url.includes('float=1'))
    let gap, still
    await drag(await spot(`[data-item="${first[1]}"]`), { x: 1200, y: 300 }, async () => { gap = await main.eval(`!!document.querySelector('.pane.gap')`); still = (await o.state()).runtime.floating; await shot('from-floating') })
    ui = main
    const { panes } = (await space()).layout.flatMap((x) => x.items ?? [x]).find((x) => x.panes?.some((p) => p.view === first[0])) ?? {}
    return same([gap, still, panes?.map((p) => p.view)], [true, true, [first[0], first[1]]])
  })
  await check('nothing went wrong on the way', async () => !/Uncaught|TypeError|ReferenceError/.test(o.output()) || o.output().slice(-400))
} catch (e) {
  failed++
  console.log(`  FAIL  ${e.stack}`)
  console.log(o.output().slice(-1500))
}
await o.stop(true)
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
