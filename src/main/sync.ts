// Sync with your account (Supabase): apps, spaces, favorites and settings as one document, browsing history,
// and tabs sent between your computers. Everything here is skipped while you are logged out.
//
// Every async step checks it still belongs to the same login and the same window (`live`): a window closed or
// an account changed meanwhile must not write what it had into the next one.
import { Notification, app, dialog } from 'electron'
import { hostname } from 'node:os'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RealtimeChannel, Session } from '@supabase/supabase-js'
import type { Device, State } from '../shared/types'
import { applyDoc, canon, emptyDoc, isPristine, mergeDocs, sameDoc, snapshot, stateToDoc, type SyncDoc } from '../shared/sync'
import { defaultState, isWebUrl } from '../shared/model'
import { accountInfo, currentSession, deviceId, lastUser, onSession, setAccountInfo, setLastUser, signOut, supabase } from './account'
import { listBrowsers } from './browsers'
import type { Orbit } from './orbit'

const STATE_DEBOUNCE_MS = 2000
const POLL_MS = 60_000
const HISTORY_BATCH = 500
const HISTORY_PAGE = 1000

/** What was last agreed with the account, so the next sync knows what changed here since. */
interface Shadow {
  userId: string
  doc: SyncDoc
  rev: number
  /** History visited after this (ms) was not sent yet. */
  historySent: number
  /** History changes in the account up to this seq were taken in. */
  historySeq: number
}

let orbit: Orbit | undefined
let shadow: Shadow | undefined
let channel: RealtimeChannel | undefined
let stateTimer: NodeJS.Timeout | undefined
let pollTimer: NodeJS.Timeout | undefined
let running: Promise<void> | undefined
let again = false
/** Goes up at every login, logout and new window: work started before is stale. */
let generation = 0
/** Sync waits (after "delete what is in the account", or while asking about another account's data). */
let paused = false

function shadowFile(): string {
  return join(app.getPath('userData'), 'sync.json')
}

function loadShadow(userId: string): Shadow | undefined {
  try {
    const raw = JSON.parse(readFileSync(shadowFile(), 'utf8')) as Partial<Shadow>
    if (raw.userId !== userId || !raw.doc) return undefined
    return { userId, doc: raw.doc, rev: Number(raw.rev) || 0, historySent: Number(raw.historySent) || 0, historySeq: Number(raw.historySeq) || 0 }
  } catch {
    return undefined
  }
}

/** Save the record, after what it describes is safely on disk here (or a crash could make it run ahead). */
function saveShadow(o?: Orbit): void {
  try {
    o?.flush()
    if (shadow) writeFileSync(shadowFile(), JSON.stringify(shadow))
    else rmSync(shadowFile(), { force: true })
  } catch (e) {
    console.error('Orbit: could not save the sync record', e)
  }
}

function user(): Session['user'] | undefined {
  return currentSession()?.user
}

/** A token for the current login and window; `live(t)` is false once either changed. */
function token(): { gen: number; o: Orbit | undefined; uid: string | undefined } {
  return { gen: generation, o: orbit, uid: user()?.id }
}
function live(t: ReturnType<typeof token>): t is { gen: number; o: Orbit; uid: string } {
  return !paused && t.gen === generation && !!t.o && t.o === orbit && !t.o.win.isDestroyed() && !!t.uid && t.uid === user()?.id
}

function fail(e: unknown): void {
  const message = e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e)
  console.error('Orbit: sync failed', e)
  setAccountInfo({ syncing: false, error: `同期できませんでした：${message}` })
}

// ---------- apps, spaces, favorites, settings ----------

/**
 * One round: this computer's changes and the account's, merged, saved there, then shown here. Nothing is shown
 * before the account took it (rev check), so a conflict never leaves a half-merged state here to be mistaken
 * for local changes; and a local change made meanwhile starts the round again.
 */
async function syncStateOnce(t: ReturnType<typeof token>): Promise<void> {
  const sb = supabase()
  if (!sb || !live(t)) return
  const { o, uid } = t
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: row, error } = await sb.from('orbit_state').select('doc, rev').eq('user_id', uid).maybeSingle()
    if (error) throw error
    if (!live(t)) return
    const remote = row ? (row.doc as SyncDoc) : undefined
    const start: State = o.state
    const now = Date.now()
    // A new install takes the account's document as it is; otherwise this computer's changes join it.
    const local = !shadow && remote && isPristine(start) ? emptyDoc() : stateToDoc(start, shadow?.doc, now, 0)
    const merged = mergeDocs(local, remote)
    const next = applyDoc(start, merged)
    // What this computer will show, as a document (the same as merged, unless applying tidied something).
    const shown = stateToDoc(next, merged, now)
    const rev = row ? Number(row.rev) : 0
    let newRev = rev
    if (!row || !sameDoc(shown, remote)) {
      // Something changed here while this round was working: start over with it.
      if (canon(snapshot(o.state)) !== canon(snapshot(start))) continue
      if (!row) {
        const { error: e } = await sb.from('orbit_state').insert({ user_id: uid, doc: shown, rev: 1, updated_by: deviceId() })
        if (e) {
          if (e.code === '23505') continue // Another computer was first: merge with that.
          throw e
        }
        newRev = 1
      } else {
        const { data: done, error: e } = await sb
          .from('orbit_state')
          .update({ doc: shown, rev: rev + 1, updated_by: deviceId(), updated_at: new Date().toISOString() })
          .eq('user_id', uid)
          .eq('rev', rev)
          .select('rev')
        if (e) throw e
        if (!done?.length) continue // Changed meanwhile: take that in and try again.
        newRev = rev + 1
      }
    }
    if (!live(t)) return
    // Show it. A change made in the last moment (between the check and now) waits for the next round.
    if (canon(snapshot(o.state)) === canon(snapshot(start))) {
      // Onto the state of this moment: a tab opened, or a folder closed, while this round was working stays so.
      const fresh = applyDoc(o.state, merged)
      if (canon(fresh) !== canon(o.state)) o.applySynced(fresh)
    } else {
      again = true
    }
    shadow = { historySent: 0, historySeq: 0, ...shadow, userId: uid, doc: shown, rev: newRev }
    saveShadow(o)
    return
  }
  throw new Error('ほかのコンピュータと同時に変更が続いています')
}

/** Sync now, or right after the round in progress. */
function syncAll(): Promise<void> {
  if (running) {
    again = true
    return running
  }
  const t = token()
  if (!live(t)) return Promise.resolve()
  running = (async () => {
    setAccountInfo({ syncing: true })
    try {
      do {
        again = false
        await syncStateOnce(t)
        await syncHistory(t)
      } while (again && live(t))
      setAccountInfo({ syncing: false, ...(live(t) ? { syncedAt: Date.now(), error: undefined } : {}) })
    } catch (e) {
      fail(e)
    } finally {
      running = undefined
    }
  })()
  return running
}

function scheduleState(): void {
  if (!user() || paused) return
  // Nothing synced changed (a page title, how often an app was opened): no need to ask the account.
  if (orbit && shadow && sameDoc(stateToDoc(orbit.state, shadow.doc, 0), shadow.doc)) return
  clearTimeout(stateTimer)
  stateTimer = setTimeout(() => void syncAll(), STATE_DEBOUNCE_MS)
}

// ---------- history ----------

async function syncHistory(t: ReturnType<typeof token>): Promise<void> {
  const sb = supabase()
  if (!sb || !live(t) || !shadow) return
  const { o } = t
  // Send what was visited here since last time, oldest first, in batches. The cursor only moves past a time once
  // every visit at that time is sent (two visits can share a millisecond).
  o.history.flush()
  // The cursor never goes past this moment, taken before collecting: a visit merged from a computer whose clock
  // runs fast would otherwise move it past visits made here meanwhile, and they would never be sent. Such visits
  // are sent again until this clock catches up (harmless: the account keeps the later time of each page).
  const cutoff = Date.now() - 1 // a visit in this same millisecond, after the snapshot, is still sent next time
  // A cursor already ahead of the clock (saved by 0.1.1) may have skipped visits: send everything again, once.
  if (shadow.historySent > cutoff) shadow.historySent = 0
  const out = o.history.since(shadow.historySent).sort((a, b) => a.at - b.at)
  for (let i = 0; i < out.length; i += HISTORY_BATCH) {
    const batch = out.slice(i, i + HISTORY_BATCH)
    const { error } = await sb.rpc('orbit_push_history', { rows: batch.map((r) => ({ app_id: r.appId, url: r.url, title: r.title, at: r.at })) })
    if (error) throw error
    if (!live(t) || !shadow) return
    const last = batch[batch.length - 1].at
    const following = out[i + HISTORY_BATCH]?.at
    shadow.historySent = Math.min(following === last ? last - 1 : last, cutoff)
    saveShadow()
  }
  // Take in what changed in the account since last time (by the account's own counter, so late visits arrive).
  for (;;) {
    const { data, error } = await sb
      .from('orbit_history')
      .select('app_id, url, title, at, seq')
      .gt('seq', shadow.historySeq)
      .order('seq', { ascending: true })
      .limit(HISTORY_PAGE)
    if (error) throw error
    if (!live(t) || !shadow || !data?.length) return
    o.history.merge(data.map((r) => ({ appId: r.app_id as string, url: r.url as string, title: (r.title as string) ?? '', at: Number(r.at) })))
    shadow.historySeq = Number(data[data.length - 1].seq)
    saveShadow(o)
    if (data.length < HISTORY_PAGE) return
  }
}

function forgetHistory(appId: string): void {
  const sb = supabase()
  if (!sb || !user() || paused) return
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
  const { data: mine, error: readError } = await sb.from('orbit_devices').select('id').eq('id', id).maybeSingle()
  if (readError) throw readError
  const row = { id, platform: process.platform, last_seen: new Date().toISOString() }
  const { error } = mine ? await sb.from('orbit_devices').update(row).eq('id', id) : await sb.from('orbit_devices').insert({ ...row, name: hostname().replace(/\.local$/, '') })
  if (error) throw error
  await refreshDevices()
}

export async function refreshDevices(): Promise<void> {
  const sb = supabase()
  const uid = user()?.id
  if (!sb || !uid) return
  const { data, error } = await sb.from('orbit_devices').select('id, name, platform, last_seen').order('last_seen', { ascending: false })
  if (error) throw error
  if (user()?.id !== uid) return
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
let receiving = false

/** Open tabs sent to this computer (also the ones sent while Orbit was not running). */
async function receiveTabs(): Promise<void> {
  const sb = supabase()
  const t = token()
  if (!sb || !live(t) || receiving) return
  receiving = true
  try {
    const { data, error } = await sb.from('orbit_sent_tabs').select('id, from_device, url, title, app_id').eq('to_device', deviceId()).order('created_at')
    if (error) throw error
    for (const row of data ?? []) {
      if (!live(t)) return
      // Remove it first, so it is not opened twice.
      const { data: gone } = await sb.from('orbit_sent_tabs').delete().eq('id', row.id).select('id')
      if (!gone?.length || !live(t)) continue
      const url = String(row.url)
      if (!isWebUrl(url)) continue
      const o = t.o
      const tabId = o.addSentTab(url, (row.app_id as string | null) ?? undefined)
      if (!tabId) {
        // No app to give it a login: open it in another browser instead.
        listBrowsers()[0]?.open(url)
        continue
      }
      const from = accountInfo().devices?.find((d) => d.id === row.from_device)?.name ?? 'ほかのコンピュータ'
      if (!Notification.isSupported()) continue
      const note = new Notification({ title: `${from} から届いたタブ`, body: (row.title as string | null) || url })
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
  } finally {
    receiving = false
  }
}

// ---------- logging in and out ----------

async function unsubscribe(): Promise<void> {
  const c = channel
  channel = undefined
  if (c) await supabase()?.removeChannel(c)
}

async function subscribe(userId: string, gen: number): Promise<void> {
  const sb = supabase()
  if (!sb) return
  await unsubscribe()
  if (gen !== generation) return
  const me = deviceId()
  channel = sb
    .channel(`orbit-${userId}-${me}-${gen}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orbit_state', filter: `user_id=eq.${userId}` }, (p) => {
      const by = (p.new as { updated_by?: string } | undefined)?.updated_by
      if (by !== me) void syncAll()
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orbit_sent_tabs', filter: `to_device=eq.${me}` }, () => {
      void receiveTabs().catch(fail)
    })
    .subscribe()
}

/**
 * Logging in with a different account than last time on this computer: what is here belongs to the other one.
 * Ask before it goes into this account. Returns false to replace it with this account's instead.
 */
async function askAboutOtherAccount(o: Orbit, s: Session): Promise<boolean> {
  const { response } = await dialog.showMessageBox(o.win, {
    type: 'question',
    message: '前に別のアカウントでログインしていた Orbit です',
    detail: `このコンピュータのスペース・アプリ・閲覧履歴を、${s.user.email ?? 'このアカウント'} に取り込みますか？\n取り込まない場合は、このアカウントの内容に置き換わります（前のアカウントの分は、そのアカウントに残っています）。`,
    buttons: ['取り込まない', '取り込む'],
    defaultId: 0,
    cancelId: 0,
  })
  return response === 1
}

async function startSync(s: Session): Promise<void> {
  const gen = ++generation
  const o = orbit
  if (!o || o.win.isDestroyed()) return
  shadow = loadShadow(s.user.id)
  const previous = lastUser()
  if (!shadow && previous && previous !== s.user.id) {
    paused = true
    const take = await askAboutOtherAccount(o, s).catch(() => false)
    paused = false
    if (gen !== generation || o.win.isDestroyed()) return
    if (!take) {
      // Start from an empty Orbit (keeping this window's place), and never send the other account's history.
      const fresh = { ...defaultState(), settings: o.state.settings }
      o.applySynced(fresh)
      o.history.clear()
    }
  }
  setLastUser(s.user.id)
  await subscribe(s.user.id, gen)
  try {
    await registerDevice()
  } catch (e) {
    fail(e)
  }
  if (gen !== generation) return
  await syncAll()
  await receiveTabs().catch(fail)
  clearInterval(pollTimer)
  // Now and then, also with nothing changed here: history and tabs from elsewhere, in case Realtime missed them.
  pollTimer = setInterval(() => {
    void syncAll()
    void receiveTabs().catch(fail)
  }, POLL_MS)
}

function stopSync(): void {
  generation++
  clearTimeout(stateTimer)
  clearInterval(pollTimer)
  void unsubscribe()
  // The record belongs to the account that logged out; the next login (maybe another account) starts afresh.
  shadow = undefined
  saveShadow()
}

/** "Sync now" in settings. */
export function syncNow(): Promise<void> {
  if (!user()) return Promise.resolve()
  return Promise.all([syncAll(), receiveTabs().catch(fail), refreshDevices().catch(fail)]).then(() => undefined)
}

/**
 * Delete everything of yours in the account, then log out here: staying logged in would only send it all back.
 * This computer keeps what it has.
 */
export async function deleteCloudData(): Promise<void> {
  const sb = supabase()
  const u = user()
  if (!sb || !u) return
  paused = true
  generation++
  clearTimeout(stateTimer)
  clearInterval(pollTimer)
  await unsubscribe()
  await running?.catch(() => {})
  try {
    for (const table of ['orbit_sent_tabs', 'orbit_history', 'orbit_state', 'orbit_devices']) {
      const { error } = await sb.from(table).delete().eq('user_id', u.id)
      if (error) throw error
    }
    shadow = undefined
    saveShadow()
    await signOut()
    setAccountInfo({ error: 'アカウントのデータを消して、ログアウトしました。' })
  } catch (e) {
    fail(e)
  } finally {
    paused = false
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
  o.otherDevices = () => (user() ? (accountInfo().devices ?? []).filter((d) => !d.self) : [])
  // Coming back to Orbit is a good moment to catch up.
  o.win.on('focus', () => {
    if (!user() || running || Date.now() - lastFocusSync < 30_000) return
    lastFocusSync = Date.now()
    void syncAll()
  })
  if (!setUp) {
    setUp = true
    onSession((s) => (s ? void startSync(s) : stopSync()))
  }
  const s = currentSession()
  if (s) void startSync(s)
}
