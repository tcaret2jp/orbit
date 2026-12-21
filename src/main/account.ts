// Your Orbit account: log in with Google through Supabase. Google refuses logins inside an app's own window, so
// the login page opens in a real browser and comes back to Orbit at http://127.0.0.1:<port>/callback (PKCE).
// The session is kept in the data folder, encrypted with the system keychain (safeStorage).
import { Menu, app, safeStorage } from 'electron'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import type { AccountInfo } from '../shared/types'
import { listBrowsers } from './browsers'

/** The ports Orbit listens on for the login to come back. Each must be in Supabase's Redirect URLs. */
export const CALLBACK_PORTS = [53682, 53683, 53684]
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000

const URL_ = import.meta.env.MAIN_VITE_SUPABASE_URL
const KEY = import.meta.env.MAIN_VITE_SUPABASE_ANON_KEY

let client: SupabaseClient | undefined
let session: Session | null = null
let info: AccountInfo = { configured: !!(URL_ && KEY), status: 'signedOut' }
const listeners = new Set<() => void>()
const sessionListeners = new Set<(s: Session | null) => void>()

export function accountInfo(): AccountInfo {
  return info
}

export function setAccountInfo(patch: Partial<AccountInfo>): void {
  info = { ...info, ...patch }
  for (const l of listeners) l()
}

export function onAccountChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Called when you log in or out (not on token refreshes). */
export function onSession(fn: (s: Session | null) => void): () => void {
  sessionListeners.add(fn)
  return () => sessionListeners.delete(fn)
}

export function currentSession(): Session | null {
  return session
}

export function supabase(): SupabaseClient | undefined {
  return client
}

// ---------- the session on disk, encrypted ----------

function authFile(): string {
  return join(app.getPath('userData'), 'auth.bin')
}

/** supabase-js storage: everything in one encrypted file (the session and, during login, the PKCE verifier). */
function makeStorage() {
  let data: Record<string, string> = {}
  try {
    if (existsSync(authFile()) && safeStorage.isEncryptionAvailable()) {
      data = JSON.parse(safeStorage.decryptString(readFileSync(authFile()))) as Record<string, string>
    }
  } catch (e) {
    console.error('Orbit: could not read the saved login; logging in again is needed', e)
    data = {}
  }
  const save = () => {
    try {
      if (!safeStorage.isEncryptionAvailable()) return // Never write the session unencrypted.
      if (Object.keys(data).length === 0) rmSync(authFile(), { force: true })
      else writeFileSync(authFile(), safeStorage.encryptString(JSON.stringify(data)), { mode: 0o600 })
    } catch (e) {
      console.error('Orbit: could not save the login', e)
    }
  }
  return {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => {
      data[k] = v
      save()
    },
    removeItem: (k: string) => {
      delete data[k]
      save()
    },
  }
}

// ---------- this computer ----------

function deviceFile(): string {
  return join(app.getPath('userData'), 'device.json')
}

/** This computer's id among your devices (new with each install). */
export function deviceId(): string {
  try {
    const raw = JSON.parse(readFileSync(deviceFile(), 'utf8')) as { id?: unknown }
    if (typeof raw.id === 'string' && raw.id) return raw.id
  } catch {
    // None yet.
  }
  const id = randomUUID()
  writeFileSync(deviceFile(), JSON.stringify({ id }))
  return id
}

// ---------- logging in ----------

function applySession(s: Session | null): void {
  const was = session?.user.id
  session = s
  const meta = (s?.user.user_metadata ?? {}) as { full_name?: string; name?: string }
  setAccountInfo(
    s
      ? { status: 'signedIn', email: s.user.email, name: meta.full_name ?? meta.name, error: undefined }
      : { status: info.status === 'signingIn' ? 'signingIn' : 'signedOut', email: undefined, name: undefined, devices: undefined, syncedAt: undefined },
  )
  if (was !== s?.user.id) for (const l of sessionListeners) l(s)
}

/** Make the client and pick up a saved login. Call once, after the app is ready. */
export async function setupAccount(): Promise<void> {
  if (client || !URL_ || !KEY) return
  client = createClient(URL_, KEY, {
    auth: { flowType: 'pkce', storage: makeStorage(), persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  })
  client.auth.onAuthStateChange((_event, s) => applySession(s))
  const { data } = await client.auth.getSession()
  applySession(data.session)
}

let pending: { server: Server; timer: NodeJS.Timeout } | undefined

function stopPending(): void {
  if (!pending) return
  clearTimeout(pending.timer)
  pending.server.close()
  pending = undefined
}

function listen(server: Server, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => resolve(true))
  })
}

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>Orbit</title><body style="font:15px -apple-system,system-ui;padding:48px;text-align:center;color:#222">` +
  `<h2>${title}</h2><p>${body}</p></body>`

/** Ask which browser the login page should open in, when there are several. */
function chooseBrowser(): Promise<((url: string) => void) | undefined> {
  const list = listBrowsers()
  if (list.length <= 1) return Promise.resolve(list[0]?.open)
  return new Promise((resolve) => {
    let chosen = false
    const menu = Menu.buildFromTemplate([
      { label: 'どのブラウザで Google にログインしますか？', enabled: false },
      { type: 'separator' },
      ...list.map((b) => ({
        label: b.name,
        click: () => {
          chosen = true
          resolve(b.open)
        },
      })),
    ])
    // Clicks run after the menu closes, so wait a moment before deciding nothing was chosen.
    menu.popup({ callback: () => setTimeout(() => !chosen && resolve(undefined), 100) })
  })
}

/** Open Google's login in a browser and wait for it to come back. */
export async function signIn(): Promise<void> {
  if (!client || info.status === 'signedIn') return
  stopPending()
  const open = await chooseBrowser()
  if (!open) return
  const server = createServer()
  let port: number | undefined
  for (const p of CALLBACK_PORTS) {
    if (await listen(server, p)) {
      port = p
      break
    }
  }
  if (!port) return setAccountInfo({ error: 'ログインを受け取るポートが空いていません' })
  const redirectTo = `http://127.0.0.1:${port}/callback`
  const c = client
  server.on('request', (req, res) => {
    const url = new URL(req.url ?? '/', redirectTo)
    if (url.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    const code = url.searchParams.get('code')
    const done = (ok: boolean, detail = '') => {
      res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' })
      res.end(ok ? PAGE('ログインしました', 'Orbit に戻ってください。このタブは閉じてかまいません。') : PAGE('ログインできませんでした', detail))
      stopPending()
    }
    if (!code) {
      const why = url.searchParams.get('error_description') ?? 'もう一度お試しください。'
      setAccountInfo({ status: 'signedOut', error: why })
      return done(false, why)
    }
    void c.auth.exchangeCodeForSession(code).then(({ error }) => {
      if (error) {
        setAccountInfo({ status: 'signedOut', error: error.message })
        done(false, error.message)
      } else {
        done(true)
      }
    })
  })
  pending = {
    server,
    timer: setTimeout(() => {
      stopPending()
      if (info.status === 'signingIn') setAccountInfo({ status: 'signedOut' })
    }, LOGIN_TIMEOUT_MS),
  }
  const { data, error } = await c.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
  })
  if (error || !data.url) {
    stopPending()
    return setAccountInfo({ status: 'signedOut', error: error?.message ?? 'ログインを始められませんでした' })
  }
  setAccountInfo({ status: 'signingIn', error: undefined })
  open(data.url)
}

export function cancelSignIn(): void {
  stopPending()
  if (info.status === 'signingIn') setAccountInfo({ status: 'signedOut' })
}

/** Log out on this computer only. What is saved here stays. */
export async function signOut(): Promise<void> {
  stopPending()
  await client?.auth.signOut({ scope: 'local' })
  applySession(null)
}
