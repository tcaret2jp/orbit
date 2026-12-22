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
  /** The app whose login this one uses, when it is not its own: a temp tab that became an app keeps its login. */
  login?: string
  /** How many times you have opened (switched to) this app, and when last: orders the Orbit screen. */
  opens?: number
  lastOpened?: number
  /** Openings, each fading by half every 30 days, as of `lastOpened`. */
  score?: number
}

/** A tab that a link opened in a new tab. It keeps the login of the app it came from. */
export interface TempTab {
  id: string
  /** The app whose login (partition) this tab uses. '' for Orbit's own pages (orbit://settings). */
  appId: string
  /** The app it was opened from, when that is not the one whose login it uses. Closing it goes back there. */
  opener?: string
  url: string
  title?: string
  favicon?: string
}

/** One page in a Split View, and its share of the width (0..1). */
export interface Pane {
  view: string
  w: number
}

/** Pages shown side by side: one row in the sidebar. */
export interface SplitGroup {
  id: string
  panes: Pane[]
  /** The pane you were in last. */
  focus: string
}

/** A row in the sidebar: an app or tab (its view id), or a Split View. */
export type Row = string | SplitGroup

/** A folder among a space's apps. Folders do not go inside folders. */
export interface Folder {
  id: string
  name: string
  open: boolean
  items: Row[]
}

export type Item = Row | Folder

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
  /** How the apps are arranged: rows, Split Views and folders (see layout.ts). Remembered. */
  layout: Item[]
  /** How the temp tabs are arranged. Gone with them when a new window starts. */
  tabLayout: Row[]
}

export interface Settings {
  /** Show unread as a dot (default) or as a number. */
  badgeStyle: 'dot' | 'number'
  /** Mute every notification. */
  muteAll: boolean
  sidebarWidth: number
  /** Hidden: the toolbar (with the URL) goes across the top, and the sidebar slides in only while you point at the left edge. */
  sidebarHidden: boolean
  /** Look for a new version of Orbit now and then, and get it ready to install. */
  autoUpdate: boolean
  /** Extensions (by id) shown beside the page: above Favorites in the sidebar, left of Split View in the top bar. */
  pinnedExtensions: string[]
  /** A playing video goes Picture-in-Picture when you leave its tab, and comes back when you return. */
  autoPip: boolean
}

export interface State {
  version: 1
  apps: Record<string, AppDef>
  tabs: Record<string, TempTab>
  spaces: Space[]
  /** Apps shown as tiles at the top in every space. */
  favoriteIds: string[]
  activeSpaceId: string
  /** The selected view (app id or tab id) in each space. In a Split View, the pane you are in; its other panes show too. */
  activeView: Record<string, string | undefined>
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
  /** An app that has left the page its registered URL opens (shown as "/ name"; its favicon takes it back). */
  away?: boolean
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
  /** The hidden sidebar is sliding in over the page (pointer at the left edge). */
  floating: boolean
  /** Orbit is the default browser: clicked links come to it and it asks where to open them. */
  defaultBrowser: boolean
  /** The window's content width, so every part of the UI can fit itself to it. */
  windowWidth: number
  /** Orbit's own updates (set by the updater). */
  update?: UpdateInfo
  /** Your Orbit account and sync (set by the account feature). */
  account?: AccountInfo
  /** The pane the pointer is over, so its part of the sidebar lights up too (and the other way round). */
  hovered?: string
  /** The folder being named in the sidebar. */
  naming?: string
  /** While something is dragged over the page: the panes as they would be. `view` is what is being dragged. */
  preview?: { panes: Pane[]; view: string }
  /** Width an extension's side panel takes on the right of the page area, its gap included. */
  panelSpace: number
  /** The page the URL field shows, for the lock beside it and the site controls. */
  site?: SiteInfo
}

/** The site of the focused page, for the site controls next to the URL. */
export interface SiteInfo {
  /** Commands that change the site carry it back, so a page that moved on meanwhile is left alone. */
  origin: string
  host: string
  /** https (or Orbit's own page): the lock is closed. */
  secure: boolean
  /** Zoom in percent. */
  zoom: number
  /** Camera and microphone allowed for this site in this app (either may be allowed alone, when only it was asked for). */
  camera: boolean
  microphone: boolean
  /** Both can be allowed from the site controls (https, or http on localhost). */
  mediaAllowed: boolean
}

/** Another computer signed in to the same account, where tabs can be sent. */
export interface Device {
  id: string
  name: string
  platform: string
  lastSeen: string
  /** This computer. */
  self?: boolean
}

export interface AccountInfo {
  /** Orbit was built with a Supabase project: logging in is possible. */
  configured: boolean
  status: 'signedOut' | 'signingIn' | 'signedIn'
  email?: string
  name?: string
  /** Last time state and history went both ways without an error. */
  syncedAt?: number
  syncing?: boolean
  error?: string
  devices?: Device[]
}

export interface UpdateInfo {
  /** The running version. */
  current: string
  /**
   * - unsupported: this copy cannot update itself (development, or not in an Applications folder).
   * - ready: `version` is downloaded and installs when you restart (or quit) Orbit.
   */
  status: 'idle' | 'checking' | 'upToDate' | 'downloading' | 'ready' | 'error' | 'unsupported'
  /** The newer version found. */
  version?: string
  error?: string
  checkedAt?: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type OverlayMode =
  | { kind: 'none' }
  /** `pane`: choosing what goes in that empty pane; the bar sits over it. */
  | { kind: 'command'; editUrl: boolean; pane?: string }
  | { kind: 'addApp'; spaceId: string; favorite: boolean }
  | { kind: 'addSpace' }
  | { kind: 'editApp'; appId: string }
  | { kind: 'editSpace'; spaceId: string }
  | { kind: 'peek'; url: string; title?: string; rect: Rect }
  /** The site controls next to the URL (Arc's popover). x, y: its corner below the button, in window coordinates;
   *  align: which side of the popover lines up with x. */
  | { kind: 'site'; x: number; y: number; align: 'left' | 'right' }

export interface HistoryEntry {
  url: string
  title: string
  at: number
}

export interface Suggestion {
  kind: 'app' | 'tab' | 'history' | 'url' | 'search' | 'action' | 'group'
  /** View id for app or tab, the Split View's id for a group, url for history, url and search, the action's id for an action. */
  target: string
  title: string
  subtitle: string
  favicon?: string
  /** For history: the app whose login to use. */
  appId?: string
  /** For an action: the emoji shown in place of a favicon. */
  glyph?: string
  /** For a group: its panes. */
  icons?: { favicon?: string; label: string }[]
}

/** Somewhere a link can open outside Orbit: another browser, in one of its profiles. */
export interface BrowserTarget {
  id: string
  /** e.g. "Chrome — 仕事" */
  name: string
  /** Which browser (profiles of one browser share it), and its name: "chrome", "Chrome". */
  browser: string
  browserName: string
  /** The profile's own name, when the browser has several. */
  profile?: string
  /** The account signed in to that profile (Chromium), to tell profiles apart. */
  account?: string
  /** The browser's app icon and the profile's picture, as data URLs. */
  icon?: string
  picture?: string
}

/** Where to open a URL picked in the command bar. */
export type OpenTarget =
  | { kind: 'app'; appId: string }
  /** A space: a new tab there, with the login of its first app. */
  | { kind: 'space'; spaceId: string }
  | { kind: 'newApp' }
  | { kind: 'browser'; id: string }
  /** Another of your computers (signed in to the same account): the tab is sent there. */
  | { kind: 'device'; id: string }
