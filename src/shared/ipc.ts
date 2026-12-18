// Messages between the window UI (sidebar, overlay) and the main process.
import type { OverlayMode, RuntimeState, Settings, State, Suggestion } from './types'

export type Command =
  | { type: 'selectView'; viewId: string }
  | { type: 'selectSpace'; spaceId: string }
  | { type: 'shiftSpace'; delta: 1 | -1 }
  | { type: 'closeTab'; tabId: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'toggleSidebar' }
  | { type: 'openOverlay'; mode: OverlayMode }
  | { type: 'closeOverlay' }
  | { type: 'addApp'; name: string; url: string; spaceId: string; favorite: boolean }
  | { type: 'updateApp'; appId: string; name: string; url: string }
  | { type: 'addSpace'; name: string; icon: string; color: string }
  | { type: 'updateSpace'; spaceId: string; name: string; icon: string; color: string }
  | { type: 'move'; list: 'favorites' | 'pinned' | 'tabs'; id: string; index: number }
  | { type: 'setFavorite'; appId: string; favorite: boolean }
  | { type: 'pick'; suggestion: Suggestion }
  | { type: 'navigate'; url: string }
  | { type: 'settings'; patch: Partial<Settings> }
  /** Open the system emoji picker (macOS Character Viewer) for the focused field. */
  | { type: 'emojiPanel' }
  /** Copy the URL of the page the URL field shows. */
  | { type: 'copyUrl' }
  | { type: 'contextMenu'; target: 'app' | 'tab' | 'space'; id: string }
  | { type: 'peekToTab' }
  | { type: 'toggleSplit' }
  | { type: 'installExtension'; idOrUrl: string }
  | { type: 'removeExtension'; id: string }
  | { type: 'openWebStore' }

export interface InitPayload {
  state: State
  runtime: RuntimeState
  overlay: OverlayMode
}

export interface ExtensionInfo {
  id: string
  name: string
  version: string
}

export interface OrbitApi {
  init(): Promise<InitPayload>
  send(cmd: Command): void
  suggest(query: string): Promise<Suggestion[]>
  extensions(): Promise<ExtensionInfo[]>
  onState(cb: (s: State) => void): () => void
  onRuntime(cb: (r: RuntimeState) => void): () => void
  onOverlay(cb: (o: OverlayMode) => void): () => void
}

export const CH = {
  init: 'orbit:init',
  cmd: 'orbit:cmd',
  suggest: 'orbit:suggest',
  extensions: 'orbit:extensions',
  state: 'orbit:state',
  runtime: 'orbit:runtime',
  overlay: 'orbit:overlay',
  // From web pages (web preload).
  notify: 'orbit:web-notify',
  notifyClick: 'orbit:web-notify-click',
  peek: 'orbit:web-peek',
} as const
