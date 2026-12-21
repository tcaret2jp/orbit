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

  /**
   * Every app's history, each entry with the app whose login it was visited in: `first`'s own pages come first
   * (so they win a page both visited, and are never crowded out), then the rest, newest first.
   */
  all(first?: string): (HistoryEntry & { appId: string })[] {
    const own = this.forApp(first).map((h) => ({ ...h, appId: first! }))
    const rest = Object.entries(this.data)
      .filter(([appId]) => appId !== first)
      .flatMap(([appId, list]) => list.map((h) => ({ ...h, appId })))
      .sort((a, b) => b.at - a.at)
    return [...own, ...rest]
  }

  removeApp(appId: string): void {
    const had = !!this.data[appId]
    delete this.data[appId]
    this.saver.run()
    if (had) for (const hook of this.removeHooks) hook(appId)
  }

  /** Called when an app's history is forgotten (the sync feature forgets it in your account too). */
  readonly removeHooks: ((appId: string) => void)[] = []

  /** Forget all history here (not in your account). */
  clear(): void {
    this.data = {}
    this.saver.run()
  }

  /** Entries visited after `at`, for every app (to send to your account). */
  since(at: number): { appId: string; url: string; title: string; at: number }[] {
    const out: { appId: string; url: string; title: string; at: number }[] = []
    for (const [appId, list] of Object.entries(this.data)) for (const h of list) if (h.at > at) out.push({ appId, ...h })
    return out
  }

  /** Take in history from your other computers: the later visit of a page wins. */
  merge(rows: { appId: string; url: string; title: string; at: number }[]): void {
    if (!rows.length) return
    const touched = new Set<string>()
    for (const r of rows) {
      if (!/^https?:/.test(r.url)) continue
      const list = this.data[r.appId] ?? (this.data[r.appId] = [])
      const old = list.find((h) => h.url === r.url)
      if (old && old.at >= r.at) continue
      if (old) {
        old.at = r.at
        old.title = r.title
      } else {
        list.push({ url: r.url, title: r.title, at: r.at })
      }
      touched.add(r.appId)
    }
    for (const appId of touched) this.data[appId] = this.data[appId].sort((a, b) => b.at - a.at).slice(0, HISTORY_PER_APP)
    if (touched.size) this.saver.run()
  }

  flush(): void {
    this.saver.flush()
  }
}
