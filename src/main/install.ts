// A reinstalled Orbit starts empty. macOS does not tell an app it is being deleted, so Orbit marks its own
// bundle with an id and keeps the same id in its data folder. A fresh copy of Orbit.app has no mark: if the data
// folder has one, that data was left by a deleted Orbit. It goes to the Trash (spaces, history, extensions and
// logins), so it can still be put back by hand. What is synced to your account comes back when you log in again.
// Anything unclear (a mark that cannot be read or written) leaves the data as it is.
import { app, shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { KEEP_ON_WIPE, decideInstall, isInstalledBundle } from '../shared/install'

export const INSTALL_XATTR = 'dev.tcaret2jp.orbit.install'

/** /Applications/Orbit.app, from /Applications/Orbit.app/Contents/MacOS/Orbit. */
export function bundlePath(): string {
  return resolve(process.execPath, '../../..')
}

/** The mark on the bundle: undefined when there is none, null when it could not be read. */
export function readBundleMark(bundle: string): string | undefined | null {
  try {
    return execFileSync('/usr/bin/xattr', ['-p', INSTALL_XATTR, bundle], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() || undefined
  } catch (e) {
    const stderr = String((e as { stderr?: unknown }).stderr ?? '')
    return /No such xattr/i.test(stderr) ? undefined : null
  }
}

/** Write the mark and read it back. False if it did not stick. */
export function writeBundleMark(bundle: string, id: string): boolean {
  try {
    execFileSync('/usr/bin/xattr', ['-w', INSTALL_XATTR, id, bundle], { stdio: 'ignore' })
  } catch {
    return false
  }
  return readBundleMark(bundle) === id
}

function installFile(): string {
  return join(app.getPath('userData'), 'install.json')
}

function readFileMark(): string | undefined {
  try {
    const raw = JSON.parse(readFileSync(installFile(), 'utf8')) as { id?: unknown }
    return typeof raw.id === 'string' && raw.id ? raw.id : undefined
  } catch {
    return undefined
  }
}

/** The id this install carries (the updater marks the new bundle with it). */
export function installId(): string | undefined {
  return readFileMark()
}

function writeFileMark(id: string): void {
  mkdirSync(app.getPath('userData'), { recursive: true })
  writeFileSync(installFile(), JSON.stringify({ id, at: new Date().toISOString() }))
}

function hasData(dir: string): boolean {
  if (!existsSync(dir)) return false
  return readdirSync(dir).some((name) => !KEEP_ON_WIPE.has(name) && name !== 'launch.log')
}

/** This copy is the installed Orbit.app and it can be marked. */
export function isMarkable(bundle: string): boolean {
  if (!isInstalledBundle(bundle, app.getPath('home'))) return false
  try {
    accessSync(bundle, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Old bundles an update left beside the app (kept until the new version has started once). */
function removeUpdateLeftovers(bundle: string): void {
  try {
    const dir = dirname(bundle)
    for (const name of readdirSync(dir)) {
      if (/^Orbit\.app\.(updating|new)-\d+$/.test(name)) rmSync(join(dir, name), { recursive: true, force: true })
    }
  } catch {
    // Only tidying.
  }
}

/**
 * Check at launch, before Orbit reads anything from its data folder. Returns true when Orbit is restarting
 * (after putting the data of a deleted install in the Trash): the caller must do nothing else.
 */
export function checkInstall(): boolean {
  // Only an installed Orbit on macOS: never in development, nor with a test data folder.
  if (!app.isPackaged || process.platform !== 'darwin' || process.env.ORBIT_USER_DATA) return false
  const bundle = bundlePath()
  const dir = app.getPath('userData')
  const bundleMark = readBundleMark(bundle)
  const fileMark = readFileMark()
  const decision = decideInstall({ bundleMark, fileMark, hasData: hasData(dir), writable: isMarkable(bundle) })
  if (decision === 'ok') {
    removeUpdateLeftovers(bundle)
    return false
  }
  if (decision === 'skip') return false
  // Mark the bundle first, and only go on if it stuck: otherwise the next start would wipe again.
  const id = decision === 'adopt' && fileMark ? fileMark : randomUUID()
  if (!writeBundleMark(bundle, id)) {
    console.error('Orbit: could not mark the app; leaving the data as it is')
    return false
  }
  if (decision !== 'wipe') {
    writeFileMark(id)
    return false
  }
  // Move everything out of the data folder in one go (same disk), then to the Trash.
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const aside = join(dirname(dir), `Orbit 以前のデータ ${stamp}`)
  try {
    mkdirSync(aside)
    for (const name of readdirSync(dir)) if (!KEEP_ON_WIPE.has(name)) renameSync(join(dir, name), join(aside, name))
  } catch (e) {
    console.error('Orbit: could not move the old data aside', e)
  }
  writeFileMark(id)
  // Chromium may already have opened files in the data folder: start again on a clean one.
  void app
    .whenReady()
    .then(() => shell.trashItem(aside))
    .catch((e) => console.error('Orbit: could not put the old data in the Trash', e))
    .finally(() => {
      app.relaunch()
      app.exit(0)
    })
  return true
}
