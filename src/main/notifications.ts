// Notifications from web pages: show them as OS notifications unless muted, and count them as unread.
import { Notification, ipcMain } from 'electron'
import { CH } from '../shared/ipc'
import { appIdOfView, loginApp } from '../shared/model'
import type { Orbit } from './orbit'

interface WebNotice {
  id: number
  doc: string
  title: string
  body: string
  tag: string
  silent: boolean
}

const WINDOW_MS = 10_000
const MAX_PER_WINDOW = 5

function isNotice(n: unknown): n is WebNotice {
  const x = n as WebNotice
  return !!x && typeof x.id === 'number' && typeof x.doc === 'string' && typeof x.title === 'string' && typeof x.body === 'string'
}

export function setupNotifications(orbit: Orbit): void {
  // Keep shown notifications referenced, or they can be garbage collected before a click.
  const shown = new Set<Notification>()
  /** Recent notification times per page, to stop a page from flooding. */
  const recent = new Map<number, number[]>()

  ipcMain.removeAllListeners(CH.notify)
  ipcMain.on(CH.notify, (e, n: unknown) => {
    if (!isNotice(n)) return
    const viewId = orbit.viewIdOf(e.sender)
    if (!viewId || e.senderFrame !== e.sender.mainFrame) return
    const now = Date.now()
    const times = (recent.get(e.sender.id) ?? []).filter((t) => now - t < WINDOW_MS)
    if (times.length >= MAX_PER_WINDOW) return
    times.push(now)
    recent.set(e.sender.id, times)

    const state = orbit.state
    const appId = appIdOfView(state, viewId)
    // An app that shares another's login still goes by its own name and mute.
    const app = state.apps[viewId] ?? (appId ? loginApp(state, appId) : undefined)
    if (!app) return
    const looking = orbit.win.isFocused() && orbit.isVisible(viewId)
    if (!looking) orbit.bumpUnread(viewId)
    if (state.settings.muteAll || app.muted || looking || !Notification.isSupported()) return
    const note = new Notification({ title: n.title || app.name, subtitle: app.name, body: n.body, silent: n.silent })
    shown.add(note)
    const sender = e.sender
    note.on('click', () => {
      if (orbit.win.isDestroyed()) return
      orbit.win.show()
      orbit.win.focus()
      if (orbit.viewIdOf(sender) !== viewId) return
      orbit.goToView(viewId)
      if (!sender.isDestroyed()) sender.send(CH.notifyClick, { id: n.id, doc: n.doc })
    })
    note.on('close', () => shown.delete(note))
    note.show()
    setTimeout(() => shown.delete(note), 10 * 60 * 1000)
  })

  orbit.disposeHooks.push(() => {
    for (const note of shown) note.close()
    shown.clear()
    recent.clear()
  })
}
