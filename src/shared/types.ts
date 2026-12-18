// Data that is saved to disk (state.json).

/** A web app: a home URL with its own login (Electron partition). */
export interface AppDef {
  id: string
  name: string
  url: string
  /** Last favicon URL seen for this app, if any. */
  favicon?: string
  /** Mute OS notifications from this app. */
  muted?: boolean
  /** How many times you have opened (switched to) this app, and when last: orders the Orbit screen. */
  opens?: number
  lastOpened?: number
  /** Openings, each fading by half every 30 days, as of `lastOpened`. */
  score?: number
}

/** A tab that a link opened in a new tab. It keeps the login of the app it came from. */
export interface TempTab {
  id: string
  /** The app whose login (partition) this tab uses. */
  appId: string
  url: string
  title?: string
  favicon?: string
}

export interface Space {
  id: string
  name: string
  /** A short emoji or letter shown in the space bar and above the pinned apps. */
  icon: string
  /** Sidebar tint, as a CSS colour. */
  color: string
  /** Apps pinned in this space, in order. */
  appIds: string[]
  /** Temporary tabs in this space, newest first. */
  tabIds: string[]
}

export interface Settings {
  /** Show unread as a dot (default) or as a number. */
  badgeStyle: 'dot' | 'number'
  /** Mute every notification. */
  muteAll: boolean
  sidebarWidth: number
  sidebarHidden: boolean
  /** Arc's toolbar across the top of the window (URL in the middle). Off puts the URL in the sidebar. */
  topBar: boolean
  /** 'cosmos': the whole window as a dark space-exploration deck. 'arc': light, tinted with the space colour. */
  theme: 'cosmos' | 'arc'
}

export interface State {
  version: 1
  apps: Record<string, AppDef>
  tabs: Record<string, TempTab>
  spaces: Space[]
  /** Apps shown as tiles at the top in every space. */
  favoriteIds: string[]
  activeSpaceId: string
  /** The selected view (app id or tab id) in each space. */
  activeView: Record<string, string | undefined>
  /** The second view shown in Split View, per space. */
  splitView: Record<string, string | undefined>
  settings: Settings
}

// Data that only lives while the app runs.

export interface ViewInfo {
  url: string
  title: string
  favicon?: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  unread: number
}

export interface RuntimeState {
  views: Record<string, ViewInfo>
  /** The partition of the selected view, for the extension buttons. */
  activePartition?: string
  /** webContents id of the selected view, for the extension buttons. */
  activeWebContentsId?: number
  /** The view that the URL field and back/forward act on (the focused pane in Split View). */
  focusedViewId?: string
  platform: NodeJS.Platform
  /** Goes up when extensions are added or removed. */
  extensionsVersion: number
  /** The window is on the Orbit screen (nothing opened yet). */
  home: boolean
  /** The launch animation is playing, on the way from the Orbit screen to a page. */
  launching: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type OverlayMode =
  | { kind: 'none' }
  | { kind: 'command'; editUrl: boolean }
  | { kind: 'addApp'; spaceId: string; favorite: boolean }
  | { kind: 'addSpace' }
  | { kind: 'editApp'; appId: string }
  | { kind: 'editSpace'; spaceId: string }
  | { kind: 'settings' }
  | { kind: 'peek'; url: string; title?: string; rect: Rect }

export interface HistoryEntry {
  url: string
  title: string
  at: number
}

export interface Suggestion {
  kind: 'app' | 'tab' | 'history' | 'url'
  /** View id for app or tab, url for history and url. */
  target: string
  title: string
  subtitle: string
  favicon?: string
  /** For history: the app whose login to use. */
  appId?: string
}
