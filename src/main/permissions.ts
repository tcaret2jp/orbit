// Site permissions for app sessions. Camera and microphone are asked for, like Biscuit does.
import { BrowserWindow, dialog, session as electronSession } from 'electron'
import type { Session } from 'electron'

/** Granted while the app runs: "partition|origin|media:kinds". Each app has its own login, so its own grants. */
const granted = new Set<string>()
const prepared = new Set<string>()

/** Asked for without a prompt; low risk. Notifications go through Orbit's own hook anyway. */
const ALWAYS = new Set(['notifications', 'clipboard-sanitized-write', 'fullscreen', 'pointerLock'])

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

/** What this site was allowed while Orbit runs: "camera", "microphone" (the media keys granted for its origin). */
export function grantedFor(partition: string, url: string): string[] {
  const prefix = `${partition}|${originOf(url)}|media:`
  const kinds = new Set<string>()
  for (const k of granted) {
    if (!originOf(url) || !k.startsWith(prefix)) continue
    for (const kind of k.slice(prefix.length).split(',')) {
      if (kind === 'video') kinds.add('camera')
      if (kind === 'audio') kinds.add('microphone')
    }
  }
  return [...kinds]
}

/** Camera and microphone are only ever allowed on https (and http://localhost while developing). */
export function canGrant(url: string): boolean {
  const origin = originOf(url)
  return origin.startsWith('https:') || origin.startsWith('http://localhost')
}

/** Allow camera and microphone for this site in this app until Orbit quits, without asking (https only, as when asked). */
export function grantFor(partition: string, url: string): void {
  const origin = originOf(url)
  if (!canGrant(url)) return
  for (const kinds of ['audio', 'video', 'audio,video']) granted.add(`${partition}|${origin}|media:${kinds}`)
}

/** Take back camera and microphone from this site in this app; it asks again next time. */
export function revokeFor(partition: string, url: string): void {
  const origin = originOf(url)
  if (!origin) return
  for (const k of [...granted]) if (k.startsWith(`${partition}|${origin}|media:`)) granted.delete(k)
}

export function preparePartition(partition: string, win: () => BrowserWindow | undefined, appName: () => string): Session {
  const s = electronSession.fromPartition(partition)
  if (prepared.has(partition)) return s
  prepared.add(partition)

  s.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (ALWAYS.has(permission)) return callback(true)
    if (permission !== 'media') return callback(false)
    const origin = originOf(details.requestingUrl ?? wc.getURL())
    const kinds = (details as Electron.MediaAccessPermissionRequest).mediaTypes ?? []
    const key = `${partition}|${origin}|media:${[...kinds].sort().join(',')}`
    if (!origin.startsWith('https:') && !origin.startsWith('http://localhost')) return callback(false)
    if (granted.has(key)) return callback(true)
    const what = kinds.includes('video') && kinds.includes('audio') ? 'カメラとマイク' : kinds.includes('video') ? 'カメラ' : 'マイク'
    const parent = win()
    const opts = {
      type: 'question' as const,
      buttons: ['許可', '許可しない'],
      defaultId: 1,
      cancelId: 1,
      message: `${appName()}（${origin}）が${what}を使おうとしています`,
      detail: '許可すると、Orbit を終了するまでこのサイトで使えます。',
    }
    const ask = parent ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts)
    void ask.then(({ response }) => {
      if (response === 0) granted.add(key)
      callback(response === 0)
    })
  })

  s.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (ALWAYS.has(permission)) return true
    if (permission === 'media') {
      const kind = (details as { mediaType?: string }).mediaType
      const origin = originOf(requestingOrigin)
      return [...granted].some((k) => k.startsWith(`${partition}|${origin}|media:`) && (!kind || k.includes(kind)))
    }
    return false
  })
  return s
}
