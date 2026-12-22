// Messages between the window UI (sidebar, overlay) and the main process.
import type { BrowserTarget, OpenTarget, OverlayMode, Pane, RuntimeState, Settings, State, Suggestion } from './types'

export type Command =
  | { type: 'selectView'; viewId: string }
  | { type: 'selectSpace'; spaceId: string }
  /** Take an app back to its registered URL and show it (its favicon in the sidebar). */
  | { type: 'goHome'; appId: string }
  | { type: 'shiftSpace'; delta: 1 | -1 }
  | { type: 'closeTab'; tabId: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'toggleSidebar' }
  | { type: 'openOverlay'; mode: OverlayMode }
  | { type: 'closeOverlay' }
  | { type: 'addApp'; name: string; url: string; spaceId: string; favorite: boolean; open?: boolean }
  | { type: 'updateApp'; appId: string; name: string; url: string }
  | { type: 'addSpace'; name: string; icon: string; color: string }
  | { type: 'updateSpace'; spaceId: string; name: string; icon: string; color: string }
  /** Put an app among the favorites, at `index`. */
  | { type: 'favoriteAt'; appId: string; index: number }
  /** Move a row, Split View or folder (`item`: its id) in the sidebar: before `before`, or to the end of the apps, the
   *  temp tabs or a folder (`list`: its id). `unpin`: a favorite dragged off its tile. */
  | { type: 'place'; item: string; list: string; before?: string; unpin?: boolean }
  /** Show a view side by side with `target` (a Split View's id, or a view), as pane `index`. */
  | { type: 'join'; view: string; target: string; index: number }
  /** An empty pane beside `after` (the pane you are in), with the command bar over it. */
  | { type: 'addPane'; after?: string }
  /** Take a pane out of its Split View: a temp tab closes, an app goes back to its own row. */
  | { type: 'closePane'; view: string }
  | { type: 'resizePanes'; group: string; widths: number[] }
  | { type: 'addFolder' }
  | { type: 'updateFolder'; id: string; name?: string; open?: boolean }
  /** The pointer is over this view's part of the sidebar or its pane. */
  | { type: 'hover'; view?: string }
  /** Something is being dragged in the sidebar; `preview`: the panes as they would be if dropped now. */
  | { type: 'drag'; on: boolean; preview?: { panes: Pane[]; view: string } }
  | { type: 'setFavorite'; appId: string; favorite: boolean }
  | { type: 'pick'; suggestion: Suggestion }
  /** Run an action picked in the command bar (see shared/actions.ts). */
  | { type: 'runAction'; id: string }
  | { type: 'navigate'; url: string }
  | { type: 'settings'; patch: Partial<Settings> }
  /** Open the system emoji picker (macOS Character Viewer) for the focused field. */
  | { type: 'emojiPanel' }
  /** Copy the URL of the page the URL field shows. */
  | { type: 'copyUrl' }
  /** Arc's site controls next to the URL (a popover in the overlay). x, y: where it opens, in window coordinates. */
  | { type: 'siteControls'; x: number; y: number; align: 'left' | 'right' }
  /** Zoom the focused page: +1 / -1 step, or 0 for actual size. */
  | { type: 'siteZoom'; origin: string; step: 1 | -1 | 0 }
  /** Allow or take back camera and microphone for the focused page's site, in its app. */
  | { type: 'siteMedia'; origin: string; allow: boolean }
  /** Forget the focused site's cookies and data in its app (asks first). */
  | { type: 'clearSiteData' }
  /** Right-click on an extension in the site controls: pin it, remove it, manage extensions. */
  | { type: 'extensionMenu'; id: string }
  | { type: 'contextMenu'; target: 'app' | 'tab' | 'space' | 'folder'; id: string }
  | { type: 'peekToTab' }
  | { type: 'installExtension'; idOrUrl: string }
  | { type: 'removeExtension'; id: string }
  | { type: 'openWebStore' }
  /** Open Orbit's settings tab (⌘,, orbit://settings, chrome://settings, chrome://extensions). */
  | { type: 'openSettings'; page?: 'settings' | 'extensions' }
  /** Open a URL picked in the command bar where you chose: an app's login (new tab), a new app, or another browser. */
  | { type: 'openIn'; url: string; target: OpenTarget }
  /** From the "where to open?" window a clicked link brings up: open it there, and the window goes. */
  | { type: 'pickLink'; url: string; target: OpenTarget }
  | { type: 'closePicker' }
  /** Ask the system to make Orbit the default browser (macOS asks you to confirm). */
  | { type: 'makeDefaultBrowser' }
  /** macOS: open System Settings where the default web browser is chosen. */
  | { type: 'openBrowserSettings' }
  /** While the sidebar is hidden: slide it in over the page (pointer at the left edge), or put it away. */
  | { type: 'floatSidebar'; show: boolean }
  /** Orbit's own updates: look now, install the downloaded one (restarting), or open the releases page. */
  | { type: 'checkUpdate' }
  | { type: 'restartToUpdate' }
  | { type: 'openReleases' }
  /** Your account: log in with Google (in a browser), log out, and what is kept there. */
  | { type: 'signIn' }
  | { type: 'cancelSignIn' }
  | { type: 'signOut' }
  | { type: 'syncNow' }
  | { type: 'deleteCloudData' }
  | { type: 'renameDevice'; id: string; name: string }
  | { type: 'removeDevice'; id: string }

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
  /** Other browsers (and their profiles) a link can open in. */
  browsers(): Promise<BrowserTarget[]>
  onState(cb: (s: State) => void): () => void
  onRuntime(cb: (r: RuntimeState) => void): () => void
  onOverlay(cb: (o: OverlayMode) => void): () => void
}

export const CH = {
  init: 'orbit:init',
  cmd: 'orbit:cmd',
  suggest: 'orbit:suggest',
  extensions: 'orbit:extensions',
  browsers: 'orbit:browsers',
  state: 'orbit:state',
  runtime: 'orbit:runtime',
  overlay: 'orbit:overlay',
  // From web pages (web preload).
  notify: 'orbit:web-notify',
  notifyClick: 'orbit:web-notify-click',
  peek: 'orbit:web-peek',
} as const
