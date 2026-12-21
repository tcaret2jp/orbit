// A reinstalled Orbit starts empty. macOS does not tell an app it is being deleted, so Orbit marks its own
// bundle with an id and keeps the same id in its data folder. A fresh copy of Orbit.app has no mark: if the data
// folder has one, that data was left by a deleted Orbit, and it goes (spaces, history, extensions and logins).
// What is synced to your account stays there, and comes back when you log in again.
import { app } from 'electron'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { KEEP_ON_WIPE, decideInstall, isInstalledBundle, type InstallDecision } from '../shared/install'

export const INSTALL_XATTR = 'dev.tcaret2jp.orbit.install'

/** /Applications/Orbit.app, from /Applications/Orbit.app/Contents/MacOS/Orbit. */
export function bundlePath(): string {
  return resolve(process.execPath, '../../..')
}

function readBundleMark(bundle: string): string | undefined {
  try {
    return execFileSync('/usr/bin/xattr', ['-p', INSTALL_XATTR, bundle], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined
  } catch {
    return undefined
  }
}

export function writeBundleMark(bundle: string, id: string): void {
  execFileSync('/usr/bin/xattr', ['-w', INSTALL_XATTR, id, bundle], { stdio: 'ignore' })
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

/** The id this install carries (for the updater, which marks the new bundle with it). */
export function installId(): string | undefined {
  return readFileMark()
}

function writeFileMark(id: string): void {
  writeFileSync(installFile(), JSON.stringify({ id, at: new Date().toISOString() }))
}

function hasData(dir: string): boolean {
  if (!existsSync(dir)) return false
  return readdirSync(dir).some((name) => !KEEP_ON_WIPE.has(name) && name !== 'launch.log')
}

function writable(bundle: string): boolean {
  if (!isInstalledBundle(bundle, app.getPath('home'))) return false
  try {
    accessSync(bundle, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Check at launch, before Orbit reads anything from its data folder. Returns true when Orbit is restarting
 * (after removing the data of a deleted install): the caller must do nothing else.
 */
export function checkInstall(): boolean {
  // Only an installed Orbit on macOS: never in development, nor with a test data folder.
  if (!app.isPackaged || process.platform !== 'darwin' || process.env.ORBIT_USER_DATA) return false
  const bundle = bundlePath()
  const dir = app.getPath('userData')
  let decision: InstallDecision
  const bundleMark = readBundleMark(bundle)
  const fileMark = readFileMark()
  try {
    decision = decideInstall({ bundleMark, fileMark, hasData: hasData(dir), writable: writable(bundle) })
  } catch (e) {
    console.error('Orbit: could not check the install', e)
    return false
  }
  if (decision === 'ok' || decision === 'skip') return false
  if (decision === 'wipe') {
    for (const name of readdirSync(dir)) {
      if (KEEP_ON_WIPE.has(name)) continue
      try {
        rmSync(join(dir, name), { recursive: true, force: true })
      } catch (e) {
        console.error(`Orbit: could not remove ${name}`, e)
      }
    }
  }
  // Mark both with one id. The bundle first: if that fails, nothing is recorded and the next start checks again.
  const id = decision === 'adopt' && fileMark ? fileMark : randomUUID()
  try {
    writeBundleMark(bundle, id)
    writeFileMark(id)
  } catch (e) {
    console.error('Orbit: could not mark the install', e)
  }
  if (decision !== 'wipe') return false
  // Chromium may already have opened files in the data folder: start again on a clean one.
  app.relaunch()
  app.exit(0)
  return true
}
