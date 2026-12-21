// Extension buttons, one <button is="browser-action"> each (from electron-chrome-extensions), so Orbit decides
// which show where: all of them in the site controls, only the pinned ones beside the page.
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Command } from '../../shared/ipc'
import { orbit, type Snapshot } from './store'

const send = (cmd: Command) => orbit().send(cmd)

interface ActionInfo {
  id: string
  title?: string
}

interface ActionState {
  activeTabId?: number
  actions: ActionInfo[]
}

interface BrowserActionApi {
  addEventListener(name: 'update', listener: (state: ActionState) => void): void
  removeEventListener(name: 'update', listener: (state: ActionState) => void): void
  getState(partition: string): Promise<ActionState>
  addObserver(partition: string): void
  removeObserver(partition: string): void
}

declare global {
  interface Window {
    browserAction?: BrowserActionApi
  }
}

/** The extensions that have a button in the selected app, kept up to date (badges included). */
export function useActions(snap: Snapshot): { actions: ActionInfo[]; partition?: string; tab?: number } {
  const { activePartition: partition, activeWebContentsId: tab, extensionsVersion } = snap.runtime
  const [actions, setActions] = useState<ActionInfo[]>([])
  const tabNow = useRef(tab)
  tabNow.current = tab
  useEffect(() => {
    const api = window.browserAction
    // Another app: its buttons are not this one's until its own state comes.
    setActions([])
    if (!api || !partition) return
    const onUpdate = (state: ActionState) => {
      // Updates carry no partition; one for the app you just left still names its own selected page, so skip it.
      if (state.activeTabId !== undefined && tabNow.current !== undefined && state.activeTabId !== tabNow.current) return
      setActions(state.actions.map((a) => ({ id: a.id, title: a.title })))
      // Buttons only redraw by themselves when their attributes change; a new badge or icon does not.
      queueMicrotask(() => document.querySelectorAll<HTMLElement & { update?: () => void }>('button[is="browser-action"]').forEach((b) => b.update?.()))
    }
    api.addEventListener('update', onUpdate)
    api.addObserver(partition)
    void api.getState(partition).catch(() => {})
    return () => {
      api.removeEventListener('update', onUpdate)
      api.removeObserver(partition)
    }
  }, [partition, extensionsVersion])
  return { actions, partition, tab }
}

/** One extension's button: a click runs it (its popup opens), as in Chrome. */
export function ActionButton({ id, partition, tab, alignment, class: cls, onRun }: { id: string; partition: string; tab: number; alignment: string; class?: string; onRun?: () => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  // Attributes the element reads; passed by spreading, as JSX does not know them on <button>.
  const attrs = { is: 'browser-action', id, partition, tab: String(tab), alignment }
  return (
    <button
      ref={ref}
      {...attrs}
      class={`ext-action ${cls ?? ''}`}
      onClick={() => onRun && setTimeout(onRun, 0)}
    />
  )
}

/** The pinned extensions, beside the page: above Favorites in the sidebar, left of Split View in the top bar.
 *  With none pinned (or none of them in this app), nothing is drawn, not even an empty row. */
export function PinnedExtensions({ snap, where }: { snap: Snapshot; where: 'sidebar' | 'topbar' }) {
  const { actions, partition, tab } = useActions(snap)
  const pinned = snap.state.settings.pinnedExtensions
  const shown = pinned.map((id) => actions.find((a) => a.id === id)).filter((a): a is ActionInfo => !!a)
  if (!partition || tab === undefined || shown.length === 0) return null
  return (
    <div
      class={`pinned-extensions in-${where}`}
      onContextMenuCapture={(e) => {
        const id = (e.target as HTMLElement).closest('button')?.id
        if (!id) return
        // In place of the extension's own menu: pin, remove, manage.
        e.preventDefault()
        e.stopPropagation()
        send({ type: 'extensionMenu', id })
      }}
    >
      {shown.map((a) => (
        <ActionButton key={a.id} id={a.id} partition={partition} tab={tab} alignment={where === 'sidebar' ? 'bottom right' : 'bottom left'} />
      ))}
    </div>
  )
}
