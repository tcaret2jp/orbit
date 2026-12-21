// A reinstalled Orbit starts empty. macOS does not tell an app it is being deleted, so Orbit marks its own
// bundle with an id and keeps the same id in its data folder. A fresh copy of Orbit.app has no mark: if the data
// folder has one, that data was left by a deleted Orbit, or the app was copied over from a dmg by hand. Orbit asks
// which: kept, the new app is marked; otherwise the data goes to the Trash (spaces, history, extensions and logins),
// so it can still be put back by hand. What is synced to your account comes back when you log in again.
// Anything unclear (a mark that cannot be read or written) leaves the data as it is.
import { app, dialog, shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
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
  if (decision === 'wipe') {
    // A deleted and reinstalled Orbit looks just like one copied over the old one from a dmg (an update by hand):
    // ask before anything goes to the Trash. Orbit then starts again, so nothing has read the data meanwhile.
    // If the app could not be marked, it quits instead: starting again would only ask again, over and over.
    void app
      .whenReady()
      .then(() => askAndWipe(bundle, dir, fileMark!))
      .catch((e): string => {
        console.error('Orbit: could not check the reinstall', e)
        return NOT_MARKED
      })
      .then((result) => {
        if (result === true) app.relaunch()
        else dialog.showErrorBox('Orbit を開けませんでした', result)
        app.exit(0)
      })
    return true
  }
  // Mark the bundle first, and only go on if it stuck: otherwise the next start would wipe again.
  const id = decision === 'adopt' && fileMark ? fileMark : randomUUID()
  if (!writeBundleMark(bundle, id)) {
    console.error('Orbit: could not mark the app; leaving the data as it is')
    return false
  }
  writeFileMark(id)
  return false
}

const NOT_MARKED =
  'Orbit.app に目印を書けませんでした。データはそのままです。Orbit を「アプリケーション」フォルダに入れ直して、もう一度開いてください。'

/**
 * The data of an earlier Orbit is there: keep it (an update by hand), or put it in the Trash (a reinstall).
 * True when Orbit can start again; otherwise what to tell you (Orbit then quits, and does not start on half the data).
 */
async function askAndWipe(bundle: string, dir: string, fileMark: string): Promise<true | string> {
  app.focus({ steal: true })
  const { response } = await dialog.showMessageBox({
    type: 'question',
    message: '前の Orbit のデータが残っています',
    detail:
      'Orbit を新しい版に入れ替えたなら「そのまま使う」を選んでください。スペース・アプリ・ログインはそのままです。\n\n' +
      '入れ直してまっさらから始めたいなら「消して始める」を選んでください。前のデータは「Orbit 以前のデータ」としてゴミ箱に入ります。',
    buttons: ['そのまま使う', '消して始める'],
    defaultId: 0,
    cancelId: 0,
  })
  // Keep it: this app now belongs with the data.
  if (response !== 1) return writeBundleMark(bundle, fileMark) || NOT_MARKED
  // Mark the bundle first, and only go on if it stuck: otherwise the next start would ask again.
  const id = randomUUID()
  if (!writeBundleMark(bundle, id)) return NOT_MARKED
  // Move everything out of the data folder in one go (same disk), then to the Trash.
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const aside = join(dirname(dir), `Orbit 以前のデータ ${stamp}`)
  const moved: string[] = []
  try {
    mkdirSync(aside)
    for (const name of readdirSync(dir)) {
      if (KEEP_ON_WIPE.has(name)) continue
      renameSync(join(dir, name), join(aside, name))
      moved.push(name)
    }
  } catch (e) {
    // Never start on half the data: put back what was moved, and the app belongs with the data again.
    console.error('Orbit: could not move the old data aside; putting it back', e)
    let back = true
    for (const name of moved) {
      try {
        renameSync(join(aside, name), join(dir, name))
      } catch (e2) {
        back = false
        console.error(`Orbit: could not put ${name} back (it is in ${aside})`, e2)
      }
    }
    if (!back) return halfMoved(aside)
    try {
      rmdirSync(aside)
    } catch {
      // Only tidying.
    }
    return writeBundleMark(bundle, fileMark) || NOT_MARKED
  }
  try {
    writeFileMark(id)
  } catch (e) {
    console.error('Orbit: could not write install.json', e)
    return halfMoved(aside)
  }
  try {
    await shell.trashItem(aside)
  } catch (e) {
    console.error('Orbit: could not put the old data in the Trash', e)
  }
  return true
}

/** The data is split between the data folder and `aside`: say where it is, and start nothing. */
function halfMoved(aside: string): string {
  return `前のデータを移している途中で失敗しました。Orbit は開かずに終了します。データの一部は「${aside}」にあります。`
}
