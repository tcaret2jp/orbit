// Preload for web pages inside apps. Runs sandboxed in an isolated world.
// It routes the page's notifications through Orbit, so they can be muted per app and counted as unread.
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '../shared/ipc'

const CLICK_EVENT = 'orbit-notification-click'

contextBridge.exposeInMainWorld('__orbitNotify', (id: number, title: string, body: string, tag: string, silent: boolean) => {
  ipcRenderer.send(CH.notify, { id, title: String(title).slice(0, 200), body: String(body).slice(0, 500), tag: String(tag), silent: !!silent })
})

ipcRenderer.on(CH.notifyClick, (_e, id: number) => {
  window.dispatchEvent(new CustomEvent(CLICK_EVENT, { detail: id }))
})

// Replace window.Notification in the page itself. Runs before the page's own scripts.
contextBridge.executeInMainWorld({
  func: (clickEvent: string) => {
    const send = (window as unknown as { __orbitNotify: (...a: unknown[]) => void }).__orbitNotify
    const live = new Map<number, EventTarget & { onclick?: ((e: Event) => void) | null }>()
    let next = 1
    class OrbitNotification extends EventTarget {
      static get permission(): NotificationPermission {
        return 'granted'
      }
      static requestPermission(cb?: (p: NotificationPermission) => void): Promise<NotificationPermission> {
        cb?.('granted')
        return Promise.resolve('granted')
      }
      static maxActions = 0
      title: string
      body: string
      tag: string
      icon: string
      data: unknown
      onclick: ((e: Event) => void) | null = null
      onshow: ((e: Event) => void) | null = null
      onclose: ((e: Event) => void) | null = null
      onerror: ((e: Event) => void) | null = null
      constructor(title: string, options: NotificationOptions = {}) {
        super()
        this.title = String(title)
        this.body = options.body ?? ''
        this.tag = options.tag ?? ''
        this.icon = options.icon ?? ''
        this.data = options.data
        const id = next++
        live.set(id, this)
        send(id, this.title, this.body, this.tag, !!options.silent)
        setTimeout(() => {
          const e = new Event('show')
          this.onshow?.(e)
          this.dispatchEvent(e)
        })
      }
      close(): void {
        for (const [id, n] of live) if (n === this) live.delete(id)
        const e = new Event('close')
        this.onclose?.(e)
        this.dispatchEvent(e)
      }
    }
    window.addEventListener(clickEvent, (e) => {
      const n = live.get((e as CustomEvent<number>).detail)
      if (!n) return
      const ev = new Event('click', { cancelable: true })
      n.onclick?.(ev)
      n.dispatchEvent(ev)
    })
    Object.defineProperty(window, 'Notification', { value: OrbitNotification, writable: true, configurable: true })
  },
  args: [CLICK_EVENT],
})

// Shift+click on a link opens it in Peek instead of following it.
window.addEventListener(
  'click',
  (e) => {
    if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.button !== 0) return
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a || !/^https?:/.test(a.href)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    ipcRenderer.send(CH.peek, a.href)
  },
  true,
)
