// Saving state and history as JSON in the app's data folder.
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HistoryEntry, State } from '../shared/types'
import { normalize } from '../shared/model'

function dataPath(name: string): string {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  return join(dir, name)
}

function readJson(name: string): unknown {
  const file = dataPath(name)
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    // A file that is there but cannot be read is moved aside, never silently replaced by a fresh one.
    // If even that fails, Orbit runs without saving to it, so the original stays for you to recover.
    const aside = `${file}.broken-${Date.now()}`
    try {
      renameSync(file, aside)
      console.error(`Orbit: could not read ${name}; moved it to ${aside}`, e)
    } catch (e2) {
      readOnly.add(name)
      console.error(`Orbit: could not read ${name} or move it aside; not saving over it this time`, e, e2)
    }
    return undefined
  }
}

/** Files that could not be read nor moved aside: left untouched until the next start. */
const readOnly = new Set<string>()

/** Write to a temp file first so a crash never leaves half a file. */
function writeJson(name: string, value: unknown): void {
  if (readOnly.has(name)) return
  const file = dataPath(name)
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1))
  renameSync(`${file}.tmp`, file)
}

function debounced(fn: () => void, ms: number): { run: () => void; flush: () => void } {
  let timer: NodeJS.Timeout | undefined
  return {
    run() {
      clearTimeout(timer)
      timer = setTimeout(fn, ms)
    },
    flush() {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
        fn()
      }
    },
  }
}

export class StateFile {
  private latest: State
  private saver = debounced(() => writeJson('state.json', this.latest), 400)

  constructor() {
    this.latest = normalize(readJson('state.json'))
  }

  get(): State {
    return this.latest
  }

  set(next: State): void {
    this.latest = next
    this.saver.run()
  }

  flush(): void {
    this.saver.flush()
  }
}

const HISTORY_PER_APP = 2000

/** Browsing history, kept per app so suggestions follow that app's login (like Biscuit). */
export class HistoryFile {
  private data: Record<string, HistoryEntry[]>
  private saver = debounced(() => writeJson('history.json', this.data), 2000)

  constructor() {
    const raw = readJson('history.json')
    this.data = raw && typeof raw === 'object' ? (raw as Record<string, HistoryEntry[]>) : {}
  }

  add(appId: string, url: string, title: string): void {
    if (!/^https?:/.test(url)) return
    const list = (this.data[appId] ?? []).filter((h) => h.url !== url)
    list.unshift({ url, title, at: Date.now() })
    this.data[appId] = list.slice(0, HISTORY_PER_APP)
    this.saver.run()
  }

  setTitle(appId: string, url: string, title: string): void {
    const h = this.data[appId]?.find((x) => x.url === url)
    if (h && h.title !== title) {
      h.title = title
      this.saver.run()
    }
  }

  forApp(appId: string | undefined): HistoryEntry[] {
    return appId ? (this.data[appId] ?? []) : []
  }

  removeApp(appId: string): void {
    delete this.data[appId]
    this.saver.run()
  }

  flush(): void {
    this.saver.flush()
  }
}
