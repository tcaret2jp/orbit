// Orbit updates itself from the public releases repository. Orbit has no Developer ID (it is signed ad hoc), so the usual macOS updater
// (Squirrel) cannot be used: Orbit downloads the zip itself, checks its sha512, and a small script swaps the app
// bundle after Orbit quits. The script also carries the install mark over to the new bundle (see install.ts),
// or the new version would take itself for a reinstall and remove your data.
import { app, net, shell } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { UpdateInfo } from '../shared/types'
import { compareVersions, isSafeFileName, parseFeed, zipFor } from '../shared/version'
import { isInstalledBundle } from '../shared/install'
import { bundlePath, installId, INSTALL_XATTR, isMarkable, readBundleMark } from './install'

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
  // A test data folder has no install mark to carry over: never swap the real app from there.
  if (!app.isPackaged || process.platform !== 'darwin' || process.env.ORBIT_USER_DATA) return false
  const bundle = bundlePath()
  if (!isInstalledBundle(bundle, app.getPath('home')) || !isMarkable(bundle)) return false
  try {
    accessSync(join(bundle, '..'), constants.W_OK)
  } catch {
    return false
  }
  // The new bundle must carry this install's mark, or it would take itself for a reinstall.
  const id = installId()
  return !!id && readBundleMark(bundle) === id
}

function updatesDir(): string {
  return join(app.getPath('userData'), 'updates')
}

async function download(url: string, file: string): Promise<string> {
  const res = await net.fetch(url)
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`)
  const hash = createHash('sha512')
  const hashing = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk)
      cb(null, chunk)
    },
  })
  // pipeline passes on errors from any side (a full disk, a broken connection).
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), hashing, createWriteStream(file))
  return hash.digest('base64')
}

/** The unpacked bundle is a whole Orbit: the same app id, and its program is there. */
function looksLikeOrbit(bundle: string): boolean {
  try {
    const plist = readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8')
    return plist.includes('<string>dev.tcaret2jp.orbit</string>') && existsSync(join(bundle, 'Contents', 'MacOS', 'Orbit'))
  } catch {
    return false
  }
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
    if (!looksLikeOrbit(next)) throw new Error('the release has no Orbit.app')
    // A bundle whose signature is broken would not start once it replaces this one (macOS kills it, or calls it
    // damaged): never swap it in.
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', next])
    } catch {
      throw new Error('the new version is not signed properly')
    }
    readyApp = next
    set({ status: 'ready' })
  } catch (e) {
    console.error('Orbit: update failed', e)
    set({ status: 'error', error: e instanceof Error ? e.message : String(e), checkedAt: Date.now() })
  } finally {
    busy = false
  }
}

/**
 * The script that swaps the bundle once Orbit has quit, then (optionally) opens the new one.
 * The new bundle is copied beside the old one and marked first, so Orbit.app is never there without its mark;
 * the swap itself is two renames on the same disk. The old bundle stays beside it until the new one has started
 * (install.ts tidies it), and comes back if anything fails.
 */
const SCRIPT = `#!/bin/bash
PID="$1"; OLD="$2"; NEW="$3"; MARK="$4"; REOPEN="$5"; XATTR_NAME="$6"
reopen() { [ "$REOPEN" = 1 ] && open "$OLD"; }
for i in $(seq 1 300); do kill -0 "$PID" 2>/dev/null || break; sleep 0.2; done
# Still running (the quit was cancelled, or it hangs): never swap a running app.
if kill -0 "$PID" 2>/dev/null; then exit 1; fi
[ -n "$MARK" ] || { reopen; exit 1; }
STAGED="$OLD.new-$$"
BAK="$OLD.updating-$$"
rm -rf "$STAGED"
if ! /usr/bin/ditto "$NEW" "$STAGED"; then rm -rf "$STAGED"; reopen; exit 1; fi
/usr/bin/xattr -dr com.apple.quarantine "$STAGED" 2>/dev/null
/usr/bin/xattr -w "$XATTR_NAME" "$MARK" "$STAGED"
if [ "$(/usr/bin/xattr -p "$XATTR_NAME" "$STAGED" 2>/dev/null)" != "$MARK" ]; then rm -rf "$STAGED"; reopen; exit 1; fi
if ! mv "$OLD" "$BAK"; then rm -rf "$STAGED"; reopen; exit 1; fi
if ! mv "$STAGED" "$OLD"; then
  mv "$BAK" "$OLD"
  rm -rf "$STAGED"
  reopen
  exit 1
fi
rm -rf "$(dirname "$(dirname "$NEW")")"
reopen
rm -f "$0"
`

let installing = false

/** Start the new Orbit after the swap ("Restart to update"); otherwise it just installs on quit. */
let reopenAfter = false

/** Swap in the downloaded version now that Orbit is quitting. */
function startInstall(reopen: boolean): boolean {
  if (!readyApp || installing || !canUpdate()) return false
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

/** "Restart to update": quit, and the swap starts once quitting is certain (will-quit). */
export function restartToUpdate(): void {
  if (!readyApp) return
  reopenAfter = true
  app.quit()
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
  // Only here is quitting certain (before-quit can still be cancelled).
  app.on('will-quit', () => {
    startInstall(reopenAfter)
  })
}
