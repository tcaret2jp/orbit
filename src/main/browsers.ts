// Other browsers on this Mac, and their profiles, so a link can open "somewhere else" (like Switchbar).
import { app, shell } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BrowserTarget } from '../shared/types'

interface Found extends BrowserTarget {
  /** How to open a URL there. */
  open: (url: string) => void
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

/** Chromium profiles: folder name and the name you gave it, from "Local State". */
function chromiumProfiles(dataDir: string): { dir: string; name: string }[] {
  try {
    const local = JSON.parse(readFileSync(join(dataDir, 'Local State'), 'utf8')) as { profile?: { info_cache?: Record<string, { name?: string }> } }
    const cache = local.profile?.info_cache ?? {}
    return Object.entries(cache).map(([dir, p]) => ({ dir, name: p.name || dir }))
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
  execFile('open', args, () => {})
}

/** Every place a link can open outside Orbit. The system default browser is always last. */
export function listBrowsers(): Found[] {
  const out: Found[] = []
  if (process.platform === 'darwin') {
    const support = join(homedir(), 'Library', 'Application Support')
    for (const k of KNOWN) {
      const app = findApp(k.apps)
      if (!app) continue
      if (k.chromium) {
        const profiles = chromiumProfiles(join(support, k.chromium))
        if (profiles.length > 1) {
          for (const p of profiles) {
            out.push({ id: `${k.key}:${p.dir}`, name: `${k.name} — ${p.name}`, open: (url) => run(['-na', app, '--args', `--profile-directory=${p.dir}`, url]) })
          }
          continue
        }
      }
      if (k.firefox) {
        const profiles = firefoxProfiles(join(support, k.firefox))
        if (profiles.length > 1) {
          for (const p of profiles) out.push({ id: `${k.key}:${p}`, name: `${k.name} — ${p}`, open: (url) => run(['-na', app, '--args', '-P', p, url]) })
          continue
        }
      }
      out.push({ id: k.key, name: k.name, open: (url) => run(['-a', app, url]) })
    }
  }
  // While Orbit is the default browser, "the default browser" would only bring the link back here.
  if (!takesAnyWebLink()) out.push({ id: 'default', name: '既定のブラウザ', open: (url) => void shell.openExternal(url) })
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
