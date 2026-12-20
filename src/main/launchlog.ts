// A short record of what happened at launch, to see why a window showed (or did not).
import { app } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The order things happen in at launch (ready, a link, the window ready to show), in launch.log in Orbit's
 * data folder, written fresh each launch. Times only, never the links: it is there to see why a window showed.
 */
const t0 = Date.now()
const launchLog: string[] = []
export function noteLaunch(what: string): void {
  if (launchLog.length > 50) return
  launchLog.push(`${Date.now() - t0}ms ${what}`)
  try {
    writeFileSync(join(app.getPath('userData'), 'launch.log'), launchLog.join('\n') + '\n')
  } catch {
    // Not worth failing for.
  }
}
