// Preload for Orbit's own UI (sidebar and overlay). It exposes a small API and nothing else.
import { contextBridge, ipcRenderer } from 'electron'
import { injectBrowserAction } from 'electron-chrome-extensions/browser-action'
import { CH, type Command, type OrbitApi } from '../shared/ipc'

function listen<T>(channel: string, cb: (v: T) => void): () => void {
  const handler = (_e: unknown, v: T) => cb(v)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: OrbitApi = {
  init: () => ipcRenderer.invoke(CH.init),
  send: (cmd: Command) => ipcRenderer.send(CH.cmd, cmd),
  suggest: (query) => ipcRenderer.invoke(CH.suggest, query),
  extensions: () => ipcRenderer.invoke(CH.extensions),
  browsers: () => ipcRenderer.invoke(CH.browsers),
  onState: (cb) => listen(CH.state, cb),
  onRuntime: (cb) => listen(CH.runtime, cb),
  onOverlay: (cb) => listen(CH.overlay, cb),
}

contextBridge.exposeInMainWorld('orbit', api)

// Defines <browser-action-list>, the row of extension buttons next to the URL field.
injectBrowserAction()
