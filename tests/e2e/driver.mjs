// Runs the built Orbit with test data and talks to it over the DevTools protocol.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../..')
// Another ORBIT_E2E_PORT lets split and search run beside extensions, whose fixture pages name 47811.
const BASE = Number(process.env.ORBIT_E2E_PORT ?? 47811)
export const WEB = `http://127.0.0.1:${BASE}`
const PORT = BASE + 1
const INSPECT = BASE + 2
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** One DevTools connection: evaluate code in a page, a service worker or the main process. */
async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('no connection')) })
  let next = 1
  const waiting = new Map()
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    waiting.get(m.id)?.(m)
    waiting.delete(m.id)
  }
  const send = (method, params = {}) => new Promise((ok) => { const id = next++; waiting.set(id, ok); ws.send(JSON.stringify({ id, method, params })) })
  return {
    send,
    close: () => ws.close(),
    async eval(code, extra = {}) {
      const r = await Promise.race([
        send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true, ...extra }),
        sleep(10000).then(() => ({ timeout: true })),
      ])
      if (r.timeout) throw new Error('timed out: ' + code.slice(0, 100))
      if (r.error) throw new Error(r.error.message)
      if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text)
      return r.result.result.value
    },
  }
}

/** Put an unpacked extension in a data folder the way the Web Store installer does. Returns its id. */
export function addExtension(userData, from = join(here, 'fixture'), change = (m) => m) {
  const manifest = JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8'))
  manifest.key ??= generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const hex = createHash('sha256').update(manifest.key, 'base64').digest().subarray(0, 16).toString('hex')
  const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')
  const to = join(userData, 'Extensions', id, `${manifest.version}_0`)
  mkdirSync(to, { recursive: true })
  cpSync(from, to, { recursive: true })
  writeFileSync(join(to, 'manifest.json'), JSON.stringify(change(manifest), null, 2))
  return id
}

export async function launch({ apps = 2, extensions = [undefined], spaces = [], keep, env = {} } = {}) {
  const dir = keep ?? mkdtempSync(join(tmpdir(), 'orbit-e2e-'))
  const server = createServer((req, res) => {
    const to = new URL(req.url, WEB).searchParams.get('to')
    if (to) return res.writeHead(302, { location: to }).end()
    res.setHeader('content-type', 'text/html')
    res.end(`<!doctype html><title>${req.url}</title><h1>${req.url}</h1>`)
  })
  await new Promise((r) => server.listen(BASE, '127.0.0.1', r))
  let ids = []
  if (!keep) {
    ids = extensions.map((e) => addExtension(dir, e?.from, e?.change))
    const list = Array.from({ length: apps }, (_, i) => ({ id: `app${i + 1}`, name: `App ${i + 1}`, url: `${WEB}/app${i + 1}` }))
    writeFileSync(join(dir, 'state.json'), JSON.stringify({
      apps: Object.fromEntries(list.map((a) => [a.id, a])), tabs: {}, favoriteIds: [],
      spaces: [{ id: 'space1', name: 'Test', appIds: list.map((a) => a.id), tabIds: [], color: '#dcd6f7' }, ...spaces],
      activeSpaceId: 'space1', activeView: {}, settings: { pinnedExtensions: ids },
    }))
  }
  const electron = createRequire(import.meta.url)('electron')
  let output = ''
  const child = spawn(electron, [`--inspect=${INSPECT}`, `--remote-debugging-port=${PORT}`, '--disable-gpu', root], {
    env: { ...process.env, ORBIT_USER_DATA: dir, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => (output += d))
  child.stderr.on('data', (d) => (output += d))
  const targets = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const until = async (what, f, ms = 15000) => {
    const end = Date.now() + ms
    let last
    while (Date.now() < end) {
      try { const v = await f(); if (v) return v } catch (e) { last = e }
      await sleep(150)
    }
    throw new Error(`waited too long for ${what}${last ? ` (${last.message})` : ''}`)
  }
  /** Run code in the first target that matches. */
  const at = async (match, code, extra) => {
    const t = (await targets()).find(match)
    if (!t) throw new Error('no such page')
    const c = await connect(t.webSocketDebuggerUrl)
    try { return await c.eval(code, extra) } finally { c.close() }
  }
  /** Stay connected to the first target that matches (for mouse and keys). */
  const open = async (match) => {
    const t = (await targets()).find(match)
    if (!t) throw new Error('no such page')
    return connect(t.webSocketDebuggerUrl)
  }
  const mainUrl = await until('the main process', async () => (await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json())[0]?.webSocketDebuggerUrl)
  const main = await connect(mainUrl)
  const inMain = (code) => main.eval(`(async () => { const { BrowserWindow, webContents, session, app } = process.mainModule.require('electron'); ${code} })()`)
  const ui = (code) => at((t) => /renderer\/index\.html$/.test(t.url), code)
  await until('the window', () => ui('!!window.orbit && document.readyState === "complete"'))
  return {
    dir, ids, targets, until, at, open, inMain, ui, output: () => output,
    cmd: (c) => ui(`window.orbit.send(${JSON.stringify(c)})`),
    state: () => ui('window.orbit.init().then((x) => JSON.parse(JSON.stringify(x)))'),
    async stop(remove = !keep) {
      main.close()
      child.kill()
      await new Promise((r) => child.exitCode !== null ? r() : child.once('exit', r))
      await new Promise((r) => { server.closeAllConnections(); server.close(r) })
      if (remove) rmSync(dir, { recursive: true, force: true })
    },
  }
}
