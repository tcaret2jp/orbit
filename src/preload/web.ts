// Preload for web pages inside apps. Runs sandboxed in an isolated world.
// It routes the page's notifications through Orbit, so they can be muted per app and counted as unread.
import { contextBridge, ipcRenderer } from 'electron'
import { CH } from '../shared/ipc'

const CLICK_EVENT = 'orbit-notification-click'
/** Changes with every page load, so a click on an old notification never reaches a newer page. */
const DOC = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`

contextBridge.exposeInMainWorld('__orbitNotify', (id: unknown, title: unknown, body: unknown, tag: unknown, silent: unknown) => {
  if (typeof id !== 'number') return
  ipcRenderer.send(CH.notify, { id, doc: DOC, title: String(title).slice(0, 200), body: String(body).slice(0, 500), tag: String(tag).slice(0, 100), silent: !!silent })
})

ipcRenderer.on(CH.notifyClick, (_e, click: { id: number; doc: string }) => {
  if (click?.doc === DOC) window.dispatchEvent(new CustomEvent(CLICK_EVENT, { detail: click.id }))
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
        // Keep only recent notifications so a long-running page does not pile them up.
        if (live.size > 50) live.delete(live.keys().next().value as number)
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
      live.delete((e as CustomEvent<number>).detail)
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
    if (!e.isTrusted || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.button !== 0) return
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!a || !/^https?:/.test(a.href)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    ipcRenderer.send(CH.peek, a.href)
  },
  true,
)

// Scripts an extension runs in this page through Orbit (see Injected in src/main/extension-api.ts) talk to their
// extension over this. It is put only in that extension's world, where the page cannot reach it.
const lines = new Map<string, (msg: unknown, reply: (answered: boolean, value?: unknown) => void) => void>()
const made = new Set<number>()
ipcRenderer.on('orbit:ext-world', (_e, id: string, world: number) => {
  // Asked again when the first answer came too late; a world takes it only once.
  if (made.has(world)) return ipcRenderer.send('orbit:ext-world-ready', world)
  contextBridge.exposeInIsolatedWorld(world, '__orbitLine', {
    send: (msg: unknown) => ipcRenderer.invoke('orbit:ext-message', id, msg),
    listen: (cb: (msg: unknown, reply: (answered: boolean, value?: unknown) => void) => void) => void lines.set(id, cb),
  })
  made.add(world)
  ipcRenderer.send('orbit:ext-world-ready', world)
})
ipcRenderer.on('orbit:ext-to-page', (_e, id: string, n: number, msg: unknown) => {
  const reply = (answered: boolean, value?: unknown) => ipcRenderer.send('orbit:ext-reply', n, answered, value)
  const line = lines.get(id)
  if (line) line(msg, reply)
  else reply(false)
})
