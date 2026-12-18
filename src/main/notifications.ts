// Notifications from web pages: show them as OS notifications unless muted, and count them as unread.
import { Notification, ipcMain } from 'electron'
import { CH } from '../shared/ipc'
import { appIdOfView } from '../shared/model'
import type { Orbit } from './orbit'

interface WebNotice {
  id: number
  title: string
  body: string
  tag: string
  silent: boolean
}

export function setupNotifications(orbit: Orbit): void {
  // Keep shown notifications referenced, or they can be garbage collected before a click.
  const shown = new Set<Notification>()
  ipcMain.removeAllListeners(CH.notify)
  ipcMain.on(CH.notify, (e, n: WebNotice) => {
    const viewId = orbit.viewIdOf(e.sender)
    if (!viewId) return
    const state = orbit.state
    const appId = appIdOfView(state, viewId)
    const app = appId ? state.apps[appId] : undefined
    if (!app) return
    const looking = orbit.win.isFocused() && orbit.isVisible(viewId)
    if (!looking) orbit.bumpUnread(viewId)
    if (state.settings.muteAll || app.muted || looking || !Notification.isSupported()) return
    const note = new Notification({ title: n.title || app.name, subtitle: app.name, body: n.body, silent: n.silent })
    shown.add(note)
    note.on('click', () => {
      orbit.win.show()
      orbit.win.focus()
      orbit.goToView(viewId)
      if (!e.sender.isDestroyed()) e.sender.send(CH.notifyClick, n.id)
    })
    note.on('close', () => shown.delete(note))
    note.show()
    setTimeout(() => shown.delete(note), 10 * 60 * 1000)
  })
}
