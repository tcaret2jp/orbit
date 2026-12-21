// Telling a fresh install, a reinstall and a normal start apart (pure, so it can be tested).

/**
 * What to do with the data folder at launch.
 * - ok: the app and the data folder belong together.
 * - skip: the app cannot be marked where it runs (a mounted dmg, App Translocation): leave everything as it is.
 * - fresh: a first install with nothing saved yet: mark both.
 * - adopt: data from a version before the marks (0.1.x): keep it and mark both.
 * - wipe: the data was left by an Orbit that has since been deleted and installed again: remove it.
 */
export type InstallDecision = 'ok' | 'skip' | 'fresh' | 'adopt' | 'wipe'

export interface InstallFacts {
  /** The id written on the app bundle, if any. null: it could not be read (never a reason to remove anything). */
  bundleMark: string | undefined | null
  /** The id in install.json in the data folder, if any. */
  fileMark: string | undefined
  /** The data folder holds anything Orbit saved (state, history, logins, extensions). */
  hasData: boolean
  /** The app bundle is an installed copy that can be marked (see isInstalledBundle). */
  writable: boolean
}

export function decideInstall(f: InstallFacts): InstallDecision {
  if (f.fileMark && f.bundleMark === f.fileMark) return 'ok'
  if (!f.writable || f.bundleMark === null) return 'skip'
  if (!f.fileMark) return f.hasData ? 'adopt' : 'fresh'
  return 'wipe'
}

/**
 * Only an Orbit installed in an Applications folder is checked. A copy anywhere else (a mounted disk image, a
 * translocated copy, a fresh build in dist/) shares the same data folder, and must never remove it.
 */
export function isInstalledBundle(bundlePath: string, home: string): boolean {
  // Only the one named Orbit.app: "Orbit 2.app" or "Orbit copy.app" are other copies.
  const m = bundlePath.match(/^(.*)\/Orbit\.app\/?$/)
  return !!m && (m[1] === '/Applications' || m[1] === `${home}/Applications`)
}

/** Files Chromium holds while Orbit runs: never removed when wiping. */
export const KEEP_ON_WIPE = new Set(['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'install.json'])
