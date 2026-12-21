// Orbit updates itself from the public releases repository. Orbit is not signed, so the usual macOS updater
// (Squirrel) cannot be used: Orbit downloads the zip itself, checks its sha512, and a small script swaps the app
// bundle after Orbit quits. The script also carries the install mark over to the new bundle (see install.ts),
// or the new version would take itself for a reinstall and remove your data.
import { app, net, shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { UpdateInfo } from '../shared/types'
import { compareVersions, isSafeFileName, parseFeed, zipFor } from '../shared/version'
import { isInstalledBundle } from '../shared/install'
import { bundlePath, installId, INSTALL_XATTR } from './install'

const run = promisify(execFile)

export const RELEASES_REPO = 'tcaret2jp/orbit-releases'
const FEED_URL = `https://github.com/${RELEASES_REPO}/releases/latest/download/latest-mac.yml`
const RELEASES_PAGE = `https://github.com/${RELEASES_REPO}/releases/latest`
const FIRST_CHECK_MS = 30_000
const EVERY_MS = 6 * 60 * 60 * 1000

let info: UpdateInfo = { current: app.getVersion(), status: 'idle' }
/** The unpacked new Orbit.app, once it is ready. */
let readyApp: string | undefined
let busy = false
let timer: NodeJS.Timeout | undefined
let autoCheck = () => true
const listeners = new Set<() => void>()

function set(next: Partial<UpdateInfo>): void {
  info = { ...info, ...next }
  for (const l of listeners) l()
}

export function updateInfo(): UpdateInfo {
  return info
}

/** Called when the update info changes (to send it to the UI). Returns a function that stops it. */
export function onUpdateChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** This copy of Orbit can replace itself: installed in an Applications folder that it may write to. */
function canUpdate(): boolean {
  if (!app.isPackaged || process.platform !== 'darwin') return false
  const bundle = bundlePath()
  if (!isInstalledBundle(bundle, app.getPath('home'))) return false
  try {
    accessSync(join(bundle, '..'), constants.W_OK)
    accessSync(bundle, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function updatesDir(): string {
  return join(app.getPath('userData'), 'updates')
}

async function download(url: string, file: string): Promise<string> {
  const res = await net.fetch(url)
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`)
  const hash = createHash('sha512')
  const out = createWriteStream(file)
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      if (!out.write(value)) await new Promise((r) => out.once('drain', r))
    }
  } finally {
    await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())))
  }
  return hash.digest('base64')
}

/** Look for a newer version; download and unpack it if there is one. */
export async function checkForUpdate(): Promise<void> {
  if (!canUpdate()) return set({ status: 'unsupported' })
  if (busy || readyApp) return
  busy = true
  set({ status: 'checking', error: undefined })
  try {
    const res = await net.fetch(FEED_URL, { cache: 'no-store' })
    // No release yet: nothing to update to.
    if (res.status === 404) return set({ status: 'upToDate', checkedAt: Date.now() })
    if (!res.ok) throw new Error(`could not check (${res.status})`)
    const feed = parseFeed(await res.text())
    if (!feed) throw new Error('could not read the release')
    if (compareVersions(feed.version, app.getVersion()) <= 0) return set({ status: 'upToDate', version: undefined, checkedAt: Date.now() })
    const zip = zipFor(feed, process.arch)
    if (!zip || !isSafeFileName(zip.url) || !/^[\w.-]+$/.test(feed.version)) throw new Error('no zip for this Mac in the release')
    set({ status: 'downloading', version: feed.version, checkedAt: Date.now() })
    const dir = join(updatesDir(), feed.version)
    rmSync(updatesDir(), { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const file = join(dir, zip.url)
    const sha = await download(`https://github.com/${RELEASES_REPO}/releases/download/v${feed.version}/${zip.url}`, file)
    if (sha !== zip.sha512) throw new Error('the download does not match the release (sha512)')
    const unpacked = join(dir, 'app')
    await run('/usr/bin/ditto', ['-x', '-k', file, unpacked])
    rmSync(file, { force: true })
    const next = join(unpacked, 'Orbit.app')
    if (!existsSync(join(next, 'Contents', 'MacOS'))) throw new Error('the release has no Orbit.app')
    readyApp = next
    set({ status: 'ready' })
  } catch (e) {
    console.error('Orbit: update failed', e)
    set({ status: 'error', error: e instanceof Error ? e.message : String(e), checkedAt: Date.now() })
  } finally {
    busy = false
  }
}

/** The script that swaps the bundle once Orbit has quit, then (optionally) opens the new one. */
const SCRIPT = `#!/bin/bash
PID="$1"; OLD="$2"; NEW="$3"; MARK="$4"; REOPEN="$5"; XATTR_NAME="$6"
for i in $(seq 1 300); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
BAK="$OLD.updating-$$"
if ! mv "$OLD" "$BAK"; then [ "$REOPEN" = 1 ] && open "$OLD"; exit 1; fi
ok=0
if /usr/bin/ditto "$NEW" "$OLD"; then
  /usr/bin/xattr -dr com.apple.quarantine "$OLD" 2>/dev/null
  if [ -z "$MARK" ] || /usr/bin/xattr -w "$XATTR_NAME" "$MARK" "$OLD"; then ok=1; fi
fi
if [ "$ok" = 1 ]; then
  rm -rf "$BAK"
else
  rm -rf "$OLD"; mv "$BAK" "$OLD"
fi
rm -rf "$(dirname "$(dirname "$NEW")")"
[ "$REOPEN" = 1 ] && open "$OLD"
rm -f "$0"
`

let installing = false

/** Swap in the downloaded version when Orbit quits. `reopen`: start the new Orbit afterwards. */
function startInstall(reopen: boolean): boolean {
  if (!readyApp || installing) return false
  installing = true
  const script = join(app.getPath('temp'), `orbit-update-${process.pid}.sh`)
  writeFileSync(script, SCRIPT, { mode: 0o700 })
  const child = spawn('/bin/bash', [script, String(process.pid), bundlePath(), readyApp, installId() ?? '', reopen ? '1' : '0', INSTALL_XATTR], {
    detached: true,
    stdio: 'ignore',
  })
  child.unref()
  return true
}

/** "Restart to update". */
export function restartToUpdate(): void {
  if (startInstall(true)) app.quit()
}

export function openReleasesPage(): void {
  void shell.openExternal(RELEASES_PAGE)
}

/** Start checking now and then (if the setting allows), and install a ready update when Orbit quits. */
export function setupUpdater(isAutoOn: () => boolean): void {
  autoCheck = isAutoOn
  if (timer) return
  if (!canUpdate()) {
    set({ status: 'unsupported' })
    return
  }
  const tick = () => {
    if (autoCheck()) void checkForUpdate()
  }
  setTimeout(tick, FIRST_CHECK_MS)
  timer = setInterval(tick, EVERY_MS)
  app.on('will-quit', () => {
    startInstall(false)
  })
}
