// Sync with your account (Supabase): apps, spaces, favorites and settings as one document, browsing history,
// and tabs sent between your computers. Everything here is skipped while you are logged out.
import { Notification, app } from 'electron'
import { hostname } from 'node:os'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import type { Device } from '../shared/types'
import { applyDoc, emptyDoc, isPristine, mergeDocs, sameDoc, stateToDoc, type SyncDoc } from '../shared/sync'
import { isWebUrl } from '../shared/model'
import { accountInfo, currentSession, deviceId, onSession, setAccountInfo, supabase } from './account'
import { listBrowsers } from './browsers'
import type { Orbit } from './orbit'

const STATE_DEBOUNCE_MS = 2000
const HISTORY_EVERY_MS = 30_000
const HISTORY_BATCH = 500

/** What was last agreed with the account, so the next sync knows what changed here since. */
interface Shadow {
  userId: string
  doc: SyncDoc
  rev: number
  /** History visited after this was not sent yet. */
  historySent: number
  /** History from the account up to this was taken in. */
  historyGot: number
}

let orbit: Orbit | undefined
let shadow: Shadow | undefined
let channel: RealtimeChannel | undefined
let stateTimer: NodeJS.Timeout | undefined
let historyTimer: NodeJS.Timeout | undefined
let running: Promise<void> | undefined
let again = false

function shadowFile(): string {
  return join(app.getPath('userData'), 'sync.json')
}

function loadShadow(userId: string): Shadow | undefined {
  try {
    const raw = JSON.parse(readFileSync(shadowFile(), 'utf8')) as Shadow
    return raw.userId === userId && raw.doc ? raw : undefined
  } catch {
    return undefined
  }
}

function saveShadow(): void {
  try {
    if (shadow) writeFileSync(shadowFile(), JSON.stringify(shadow))
    else rmSync(shadowFile(), { force: true })
  } catch (e) {
    console.error('Orbit: could not save the sync record', e)
  }
}

function user(): Session['user'] | undefined {
  return currentSession()?.user
}

function fail(e: unknown): void {
  const message = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e)
  console.error('Orbit: sync failed', e)
  setAccountInfo({ syncing: false, error: `同期できませんでした：${message}` })
}

// ---------- apps, spaces, favorites, settings ----------

/** One round: this computer's changes and the account's, merged, shown here and saved there. */
async function syncStateOnce(): Promise<void> {
  const sb = supabase()
  const u = user()
  const o = orbit
  if (!sb || !u || !o || o.win.isDestroyed()) return
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: row, error } = await sb.from('orbit_state').select('doc, rev').eq('user_id', u.id).maybeSingle()
    if (error) throw error
    const remote = row ? (row.doc as SyncDoc) : undefined
    const state = o.state
    const first = !shadow
    // A new install takes the account's document as it is; otherwise this computer's changes join it.
    const local = first && remote && isPristine(state) ? emptyDoc() : stateToDoc(state, shadow?.doc, Date.now(), 0)
    const merged = mergeDocs(local, remote)
    const next = applyDoc(state, merged)
    if (JSON.stringify(next) !== JSON.stringify(state)) o.applySynced(next)
    // What this computer shows now, as a document (the same as merged, unless applying tidied something).
    const shown = stateToDoc(o.state, merged, Date.now())
    let rev = row ? Number(row.rev) : 0
    if (!row) {
      const { error: e } = await sb.from('orbit_state').insert({ user_id: u.id, doc: shown, rev: 1, updated_by: deviceId() })
      if (e) {
        if (e.code === '23505') continue // Another computer was first: merge with that.
        throw e
      }
      rev = 1
    } else if (!sameDoc(shown, remote)) {
      const { data: done, error: e } = await sb
        .from('orbit_state')
        .update({ doc: shown, rev: rev + 1, updated_by: deviceId(), updated_at: new Date().toISOString() })
        .eq('user_id', u.id)
        .eq('rev', rev)
        .select('rev')
      if (e) throw e
      if (!done?.length) continue // Changed meanwhile: take that in and try again.
      rev += 1
    }
    shadow = { ...(shadow ?? { historySent: 0, historyGot: 0 }), userId: u.id, doc: shown, rev }
    saveShadow()
    return
  }
  throw new Error('ほかのコンピュータと同時に変更が続いています')
}

/** Sync now, or right after the round in progress. */
function syncState(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  running = (async () => {
    setAccountInfo({ syncing: true })
    try {
      do {
        again = false
        await syncStateOnce()
        await syncHistory()
      } while (again)
      setAccountInfo({ syncing: false, syncedAt: Date.now(), error: undefined })
    } catch (e) {
      fail(e)
    } finally {
      running = undefined
    }
  })()
  return running
}

function scheduleState(): void {
  if (!user()) return
  // Nothing synced changed (a page title, how often an app was opened): no need to ask the account.
  if (orbit && shadow && sameDoc(stateToDoc(orbit.state, shadow.doc, 0), shadow.doc)) return
  clearTimeout(stateTimer)
  stateTimer = setTimeout(() => void syncState(), STATE_DEBOUNCE_MS)
}

// ---------- history ----------

async function syncHistory(): Promise<void> {
  const sb = supabase()
  const u = user()
  const o = orbit
  if (!sb || !u || !o || !shadow) return
  // Send what was visited here since last time, in batches.
  const out = o.history.since(shadow.historySent).sort((a, b) => a.at - b.at)
  for (let i = 0; i < out.length; i += HISTORY_BATCH) {
    const batch = out.slice(i, i + HISTORY_BATCH)
    const { error } = await sb.rpc('orbit_push_history', { rows: batch.map((r) => ({ app_id: r.appId, url: r.url, title: r.title, at: r.at })) })
    if (error) throw error
    shadow.historySent = batch[batch.length - 1].at
    saveShadow()
  }
  // Take in what was visited elsewhere since last time.
  for (;;) {
    const { data, error } = await sb
      .from('orbit_history')
      .select('app_id, url, title, at')
      .gt('at', shadow.historyGot)
      .order('at', { ascending: true })
      .limit(1000)
    if (error) throw error
    if (!data?.length) break
    o.history.merge(data.map((r) => ({ appId: r.app_id as string, url: r.url as string, title: (r.title as string) ?? '', at: Number(r.at) })))
    shadow.historyGot = Number(data[data.length - 1].at)
    saveShadow()
    if (data.length < 1000) break
  }
}

function forgetHistory(appId: string): void {
  const sb = supabase()
  if (!sb || !user()) return
  void sb
    .from('orbit_history')
    .delete()
    .eq('app_id', appId)
    .then(({ error }) => error && console.error('Orbit: could not forget history in the account', error))
}

// ---------- devices and sent tabs ----------

async function registerDevice(): Promise<void> {
  const sb = supabase()
  if (!sb || !user()) return
  const id = deviceId()
  const { data: mine } = await sb.from('orbit_devices').select('id').eq('id', id).maybeSingle()
  const row = { id, platform: process.platform, last_seen: new Date().toISOString() }
  const { error } = mine ? await sb.from('orbit_devices').update(row).eq('id', id) : await sb.from('orbit_devices').insert({ ...row, name: hostname().replace(/\.local$/, '') })
  if (error) throw error
  await refreshDevices()
}

export async function refreshDevices(): Promise<void> {
  const sb = supabase()
  if (!sb || !user()) return
  const { data, error } = await sb.from('orbit_devices').select('id, name, platform, last_seen').order('last_seen', { ascending: false })
  if (error) throw error
  const me = deviceId()
  const devices: Device[] = (data ?? []).map((d) => ({ id: d.id, name: d.name, platform: d.platform, lastSeen: d.last_seen, self: d.id === me }))
  setAccountInfo({ devices })
}

export async function renameDevice(id: string, name: string): Promise<void> {
  const sb = supabase()
  const clean = name.trim().slice(0, 60)
  if (!sb || !clean) return
  const { error } = await sb.from('orbit_devices').update({ name: clean }).eq('id', id)
  if (error) return fail(error)
  await refreshDevices().catch(fail)
}

export async function removeDevice(id: string): Promise<void> {
  const sb = supabase()
  if (!sb || id === deviceId()) return
  const { error } = await sb.from('orbit_devices').delete().eq('id', id)
  if (error) return fail(error)
  await refreshDevices().catch(fail)
}

async function sendTab(to: string, url: string, title?: string, appId?: string): Promise<void> {
  const sb = supabase()
  if (!sb || !user() || !isWebUrl(url)) return
  const { error } = await sb.from('orbit_sent_tabs').insert({ from_device: deviceId(), to_device: to, url, title: title ?? null, app_id: appId ?? null })
  if (error) return fail(error)
  const name = accountInfo().devices?.find((d) => d.id === to)?.name ?? 'ほかのコンピュータ'
  if (Notification.isSupported()) new Notification({ title: `${name} に送りました`, body: title || url, silent: true }).show()
}

const shownNotes = new Set<Notification>()

/** Open tabs sent to this computer (also the ones sent while Orbit was not running). */
async function receiveTabs(): Promise<void> {
  const sb = supabase()
  const o = orbit
  if (!sb || !user() || !o || o.win.isDestroyed()) return
  const { data, error } = await sb.from('orbit_sent_tabs').select('id, from_device, url, title, app_id').eq('to_device', deviceId()).order('created_at')
  if (error) throw error
  for (const t of data ?? []) {
    // Remove it first, so it is not opened twice.
    const { data: gone } = await sb.from('orbit_sent_tabs').delete().eq('id', t.id).select('id')
    if (!gone?.length) continue
    const url = String(t.url)
    if (!isWebUrl(url)) continue
    const tabId = o.addSentTab(url, (t.app_id as string | null) ?? undefined)
    if (!tabId) {
      // No app to give it a login: open it in another browser instead.
      listBrowsers()[0]?.open(url)
      continue
    }
    const from = accountInfo().devices?.find((d) => d.id === t.from_device)?.name ?? 'ほかのコンピュータ'
    if (!Notification.isSupported()) continue
    const note = new Notification({ title: `${from} から届いたタブ`, body: (t.title as string | null) || url })
    shownNotes.add(note)
    note.on('click', () => {
      if (o.win.isDestroyed()) return
      o.win.show()
      o.win.focus()
      if (o.state.tabs[tabId]) o.goToView(tabId)
    })
    note.on('close', () => shownNotes.delete(note))
    note.show()
  }
}

// ---------- logging in and out ----------

function subscribe(userId: string): void {
  const sb = supabase()
  if (!sb) return
  void channel?.unsubscribe()
  channel = sb
    .channel(`orbit-${userId}-${deviceId()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orbit_state', filter: `user_id=eq.${userId}` }, (p) => {
      const by = (p.new as { updated_by?: string } | undefined)?.updated_by
      if (by !== deviceId()) void syncState()
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orbit_sent_tabs', filter: `to_device=eq.${deviceId()}` }, () => {
      void receiveTabs().catch(fail)
    })
    .subscribe()
}

async function startSync(s: Session): Promise<void> {
  shadow = loadShadow(s.user.id)
  subscribe(s.user.id)
  try {
    await registerDevice()
  } catch (e) {
    fail(e)
  }
  await syncState()
  await receiveTabs().catch(fail)
  clearInterval(historyTimer)
  historyTimer = setInterval(() => {
    if (orbit && shadow && orbit.history.since(shadow.historySent).length) void syncState()
  }, HISTORY_EVERY_MS)
}

function stopSync(): void {
  clearTimeout(stateTimer)
  clearInterval(historyTimer)
  void channel?.unsubscribe()
  channel = undefined
  // The record belongs to the account that logged out; the next login (maybe another account) starts afresh.
  shadow = undefined
  saveShadow()
}

/** "Sync now" in settings. */
export function syncNow(): Promise<void> {
  if (!user()) return Promise.resolve()
  return Promise.all([syncState(), receiveTabs().catch(fail), refreshDevices().catch(fail)]).then(() => undefined)
}

/** Delete everything of yours in the account (this computer keeps what it has). */
export async function deleteCloudData(): Promise<void> {
  const sb = supabase()
  const u = user()
  if (!sb || !u) return
  try {
    for (const table of ['orbit_sent_tabs', 'orbit_history', 'orbit_state', 'orbit_devices']) {
      const { error } = await sb.from(table).delete().eq('user_id', u.id)
      if (error) throw error
    }
    shadow = undefined
    saveShadow()
    setAccountInfo({ devices: [], syncedAt: undefined, error: undefined })
  } catch (e) {
    fail(e)
  }
}

let setUp = false
let lastFocusSync = 0

/** Hook a window's Orbit into sync. Called for every new window; the account listener is set up once. */
export function connectSync(o: Orbit): void {
  orbit = o
  o.stateHooks.push(() => scheduleState())
  o.history.removeHooks.push((appId) => forgetHistory(appId))
  o.sendToDevice = (to, url, title, appId) => void sendTab(to, url, title, appId)
  // Coming back to Orbit is a good moment to catch up (in case Realtime missed something).
  o.win.on('focus', () => {
    if (!user() || running || Date.now() - lastFocusSync < 30_000) return
    lastFocusSync = Date.now()
    void syncState()
  })
  o.otherDevices = () => (user() ? (accountInfo().devices ?? []).filter((d) => !d.self) : [])
  if (!setUp) {
    setUp = true
    onSession((s) => (s ? void startSync(s) : stopSync()))
  }
  const s = currentSession()
  if (s) void startSync(s)
}
