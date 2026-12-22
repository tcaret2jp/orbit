// Searching a site from the command bar (Tab) in the real Orbit, with real keys: npm run test:search (needs a screen,
// and `npm run build` first). It works offline too: only where the results open is checked. SHOTS=<dir> saves pictures.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launch, sleep } from './driver.mjs'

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

const o = await launch({ apps: 2, extensions: [] })
const shots = process.env.SHOTS
if (shots) mkdirSync(shots, { recursive: true })
let bar
const VK = { Tab: 9, Enter: 13, Backspace: 8 }
const key = async (k) => {
  for (const type of ['keyDown', 'keyUp']) await bar.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: VK[k], ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) })
  await sleep(200)
}
const type = async (text, gap = 15) => {
  for (const c of text) {
    await bar.send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c })
    await bar.send('Input.dispatchKeyEvent', { type: 'keyUp', key: c })
    await sleep(gap)
  }
  await sleep(300)
}
const look = () => bar.eval(`(() => { const i = document.querySelector('.command input'); const t = (s) => document.querySelector(s)?.textContent ?? null; return { value: i.value, from: i.selectionStart, pill: t('.site-pill'), hint: t('.site-hint') } })()`)
const show = async (cmd) => {
  await o.cmd({ type: 'closeOverlay' }); await sleep(200)
  await o.cmd(cmd)
  if (!bar) { await o.until('the bar', async () => (await o.targets()).some((t) => /overlay\.html/.test(t.url))); bar = await o.open((t) => /overlay\.html/.test(t.url)) }
  await o.until('its field', () => bar.eval(`!!document.querySelector('.command input') && document.activeElement === document.querySelector('.command input')`))
  await sleep(300)
}
const command = () => show({ type: 'openOverlay', mode: { kind: 'command', editUrl: false } })
const shot = async (name) => { if (shots) writeFileSync(join(shots, `${name}.png`), Buffer.from((await bar.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')) }
/** The view in front: its registered address and whose login it has. */
const front = async () => {
  const { state } = await o.state()
  const id = state.activeView[state.activeSpaceId]
  const v = state.tabs[id] ?? state.apps[id]
  return [v?.url, state.tabs[id]?.appId ?? v?.login ?? id]
}

try {
  await o.cmd({ type: 'addApp', name: 'GitHub', url: 'https://github.com/', spaceId: 'space1', favorite: false })
  const github = Object.values((await o.state()).state.apps).find((a) => a.name === 'GitHub').id
  await o.cmd({ type: 'selectView', viewId: 'app1' }); await sleep(800)

  await check('fast typing stays before the completion, and the site is offered', async () => { await command(); await type('github'); await shot('1-hint'); return same(await look(), { value: 'github.com', from: 6, pill: null, hint: 'GitHub で検索Tab' }) })
  await check('Tab goes into its search', async () => { await key('Tab'); await sleep(200); await shot('2-tab'); return same(await look(), { value: '', from: 0, pill: 'GitHub', hint: null }) })
  await check('Backspace comes back to what was typed', async () => { await key('Backspace'); const l = await look(); return same([l.value, l.pill], ['github', null]) })
  await check('Enter while converting Japanese does not search; the next one opens the results with its login', async () => {
    await key('Tab')
    await bar.send('Input.imeSetComposition', { text: '平岡', selectionStart: 2, selectionEnd: 2 })
    await bar.eval(`document.querySelector('.command input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))`)
    const waiting = (await look()).pill
    await bar.send('Input.insertText', { text: '平岡' }); await sleep(150)
    await shot('3-phrase')
    await key('Enter'); await sleep(300)
    return same([waiting, ...(await front())], ['GitHub', 'https://github.com/search?q=%E5%B9%B3%E5%B2%A1', github])
  })
  await o.cmd({ type: 'selectView', viewId: 'app2' }); await sleep(300)
  await check('a site without an app opens with the login you are in', async () => { await command(); await type('youtube'); await key('Tab'); await type('a b'); await key('Enter'); await sleep(300); return same(await front(), ['https://www.youtube.com/results?search_query=a%20b', 'app2']) })
  await check('Tab still completes anything else', async () => { await command(); await type('app'); await key('Tab'); const l = await look(); return same([l.value.toLowerCase(), l.pill], ['app 1', null]) })
  console.log('over an empty pane')
  await o.cmd({ type: 'closeOverlay' }); await o.cmd({ type: 'selectView', viewId: 'app1' }); await sleep(300)
  const panes = async () => { const { state } = await o.state(); return state.spaces[0].layout.find((x) => x.panes)?.panes.map((p) => state.apps[p.view]?.login ?? p.view) }
  await check('the results open in the pane, with the login of the site’s app', async () => { await show({ type: 'addPane' }); await type('github'); await key('Tab'); await shot('4-pane'); await type('orbit'); await key('Enter'); await sleep(300); return same([await front(), await panes()], [['https://github.com/search?q=orbit', github], ['app1', github]]) })
  await check('or that of the page beside it', async () => { await o.cmd({ type: 'selectView', viewId: 'app1' }); await show({ type: 'addPane' }); await type('amazon'); await key('Tab'); await type('orbit'); await key('Enter'); await sleep(300); return same([await front(), (await panes()).length], [['https://www.amazon.co.jp/s?k=orbit', 'app1'], 3]) })
} catch (e) {
  failed++
  console.log(e)
} finally {
  bar?.close()
  await o.stop()
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
