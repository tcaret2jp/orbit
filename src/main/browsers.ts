// Other browsers on this Mac, and their profiles, so a link can open "somewhere else" (like Switchbar).
import { app, nativeImage, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BrowserTarget } from '../shared/types'

interface Found extends Omit<BrowserTarget, 'icon' | 'picture'> {
  /** How to open a URL there. */
  open: (url: string) => void
  /** The app bundle (for its icon) and the profile's picture file. */
  appPath?: string
  picturePath?: string
}

interface Known {
  key: string
  name: string
  /** App bundle names to look for. */
  apps: string[]
  /** Chromium: the data folder under ~/Library/Application Support (profiles in "Local State"). */
  chromium?: string
  /** Firefox: the folder under ~/Library/Application Support holding profiles.ini. */
  firefox?: string
}

const KNOWN: Known[] = [
  { key: 'chrome', name: 'Chrome', apps: ['Google Chrome.app'], chromium: 'Google/Chrome' },
  { key: 'arc', name: 'Arc', apps: ['Arc.app'] },
  { key: 'safari', name: 'Safari', apps: ['Safari.app'] },
  { key: 'edge', name: 'Edge', apps: ['Microsoft Edge.app'], chromium: 'Microsoft Edge' },
  { key: 'brave', name: 'Brave', apps: ['Brave Browser.app'], chromium: 'BraveSoftware/Brave-Browser' },
  { key: 'vivaldi', name: 'Vivaldi', apps: ['Vivaldi.app'], chromium: 'Vivaldi' },
  { key: 'chromium', name: 'Chromium', apps: ['Chromium.app'], chromium: 'Chromium' },
  { key: 'firefox', name: 'Firefox', apps: ['Firefox.app'], firefox: 'Firefox' },
  { key: 'zen', name: 'Zen', apps: ['Zen.app', 'Zen Browser.app'], firefox: 'zen' },
  { key: 'opera', name: 'Opera', apps: ['Opera.app'] },
]

function findApp(names: string[]): string | undefined {
  const dirs = ['/Applications', join(homedir(), 'Applications'), '/System/Cryptexes/App/System/Applications', '/System/Applications']
  for (const name of names) for (const dir of dirs) if (existsSync(join(dir, name))) return join(dir, name)
  return undefined
}

/** Chromium profiles: folder, the name you gave it, its account and picture, from "Local State". */
function chromiumProfiles(dataDir: string): { dir: string; name: string; account?: string; picture?: string }[] {
  try {
    type Info = { name?: string; user_name?: string; gaia_picture_file_name?: string; active_time?: number }
    const local = JSON.parse(readFileSync(join(dataDir, 'Local State'), 'utf8')) as { profile?: { info_cache?: Record<string, Info> } }
    const cache = local.profile?.info_cache ?? {}
    return Object.entries(cache)
      .sort((a, b) => (b[1].active_time ?? 0) - (a[1].active_time ?? 0))
      .map(([dir, p]) => ({
        dir,
        name: p.name || dir,
        account: p.user_name || undefined,
        picture: p.gaia_picture_file_name ? join(dataDir, dir, p.gaia_picture_file_name) : undefined,
      }))
  } catch {
    return []
  }
}

/** Firefox profiles by name, from profiles.ini. */
function firefoxProfiles(dataDir: string): string[] {
  try {
    const ini = readFileSync(join(dataDir, 'profiles.ini'), 'utf8')
    return [...ini.matchAll(/^\[Profile\d+\][^[]*?^Name=(.+)$/gm)].map((m) => m[1].trim())
  } catch {
    return []
  }
}

function run(args: string[]): void {
  // No shell: the URL is passed as one argument as it is.
  execFile('open', args, (err) => {
    // Only the code: the message would repeat the command, URL included.
    if (err) console.error('[orbit] could not open in the browser (exit code', (err as { code?: unknown }).code ?? '?', ')')
  })
}

/** Every place a link can open outside Orbit. The system default browser is always last. */
export function listBrowsers(): Found[] {
  const out: Found[] = []
  if (process.platform === 'darwin') {
    const support = join(homedir(), 'Library', 'Application Support')
    for (const k of KNOWN) {
      const app = findApp(k.apps)
      if (!app) continue
      const base = { browser: k.key, browserName: k.name, appPath: app }
      if (k.chromium) {
        const profiles = chromiumProfiles(join(support, k.chromium))
        if (profiles.length > 1) {
          for (const p of profiles) {
            out.push({
              ...base,
              id: `${k.key}:${p.dir}`,
              name: `${k.name} — ${p.name}`,
              profile: p.name,
              account: p.account,
              picturePath: p.picture,
              open: (url) => run(['-na', app, '--args', `--profile-directory=${p.dir}`, url]),
            })
          }
          continue
        }
      }
      if (k.firefox) {
        const profiles = firefoxProfiles(join(support, k.firefox))
        if (profiles.length > 1) {
          for (const p of profiles) out.push({ ...base, id: `${k.key}:${p}`, name: `${k.name} — ${p}`, profile: p, open: (url) => run(['-na', app, '--args', '-P', p, url]) })
          continue
        }
      }
      out.push({ ...base, id: k.key, name: k.name, open: (url) => run(['-a', app, url]) })
    }
  }
  // While Orbit is the default browser, "the default browser" would only bring the link back here.
  if (!takesAnyWebLink()) out.push({ id: 'default', name: '既定のブラウザ', browser: 'default', browserName: '既定のブラウザ', open: (url) => void shell.openExternal(url) })
  return out
}

/** A local HTML file (what macOS hands Orbit as a browser), the only kind of file that may leave Orbit. */
export function isHtmlFile(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'file:' && /\.(x?html?|shtml)$/i.test(u.pathname)
  } catch {
    return false
  }
}

/**
 * Open a URL in the browser (and profile) with this id. Web pages only, unless `htmlFile` allows a local
 * HTML file (from the "where to open?" window, for a file macOS opened with Orbit).
 */
export function openInBrowser(id: string, url: string, opts: { htmlFile?: boolean } = {}): boolean {
  let protocol = ''
  try {
    protocol = new URL(url).protocol
  } catch {
    return false
  }
  const file = protocol === 'file:' && !!opts.htmlFile && isHtmlFile(url)
  if (protocol !== 'https:' && protocol !== 'http:' && !file) return false
  // "The default browser" would hand a file to whatever opens HTML files (an editor, or Orbit again).
  if (file && id === 'default') return false
  const target = listBrowsers().find((b) => b.id === id)
  if (!target) return false
  target.open(url)
  return true
}

/** Orbit takes web links clicked in other apps. */
export function isDefaultBrowser(): boolean {
  try {
    return app.isDefaultProtocolClient('https') && app.isDefaultProtocolClient('http')
  } catch {
    return false
  }
}

/** Orbit takes http or https links: then "the default browser" could send a link straight back here. */
function takesAnyWebLink(): boolean {
  try {
    return app.isDefaultProtocolClient('https') || app.isDefaultProtocolClient('http')
  } catch {
    return false
  }
}

/** Open the system's own default-browser setting (macOS: Desktop & Dock). */
export function openBrowserSettings(): void {
  if (process.platform === 'darwin') void shell.openExternal('x-apple.systempreferences:com.apple.Desktop-Settings.extension')
}

/** Ask to become the default browser. On macOS the system shows its own "use Orbit?" question. */
export function makeDefaultBrowser(): void {
  app.setAsDefaultProtocolClient('http')
  app.setAsDefaultProtocolClient('https')
}

const icons = new Map<string, string>()
const pictures = new Map<string, { at: number; url: string }>()

/** A profile picture as a data URL (read again only when the file changes). */
function pictureOf(path: string | undefined): string | undefined {
  if (!path) return undefined
  try {
    const at = statSync(path).mtimeMs
    const hit = pictures.get(path)
    if (hit && hit.at === at) return hit.url
    const url = `data:image/png;base64,${readFileSync(path).toString('base64')}`
    pictures.set(path, { at, url })
    return url
  } catch {
    return undefined
  }
}

/**
 * An app's icon, sharp at the size the window draws it. On macOS `app.getFileIcon(…, { size: 'large' })`
 * crashes Electron 41 (a failed check in a worker thread, 2026-12-20), so use a Quick Look thumbnail there.
 */
async function appIcon(path: string): Promise<Electron.NativeImage> {
  if (process.platform === 'darwin') return nativeImage.createThumbnailFromPath(path, { width: 128, height: 128 })
  return app.getFileIcon(path, { size: 'normal' })
}

/** The browsers for the "where to open?" window: with each browser's icon and each profile's picture. */
export async function browserTargets(): Promise<BrowserTarget[]> {
  const list = listBrowsers()
  for (const path of new Set(list.map((b) => b.appPath).filter((p): p is string => !!p))) {
    if (icons.has(path)) continue
    try {
      icons.set(path, (await appIcon(path)).toDataURL())
    } catch {
      icons.set(path, '')
    }
  }
  return list.map(({ id, name, browser, browserName, profile, account, appPath, picturePath }) => ({
    id,
    name,
    browser,
    browserName,
    profile,
    account,
    icon: (appPath && icons.get(appPath)) || undefined,
    picture: pictureOf(picturePath),
  }))
}
