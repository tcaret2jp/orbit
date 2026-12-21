// Versions and the release feed (latest-mac.yml) for Orbit's own updates.

/** -1, 0 or 1, comparing "1.2.3" style versions (a leading "v" and any "-pre" part are ignored). */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0)
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

export interface ReleaseFile {
  url: string
  sha512: string
  size?: number
}

export interface ReleaseFeed {
  version: string
  files: ReleaseFile[]
}

/**
 * Read the latest-mac.yml electron-builder writes. Only the few fields Orbit needs, in the shape electron-builder
 * always writes them, so no YAML library is needed:
 *   version: 0.2.0
 *   files:
 *     - url: Orbit-0.2.0-arm64-mac.zip
 *       sha512: …
 *       size: 123
 */
export function parseFeed(text: string): ReleaseFeed | undefined {
  const version = text.match(/^version:\s*['"]?([\w.-]+)['"]?\s*$/m)?.[1]
  if (!version) return undefined
  const files: ReleaseFile[] = []
  let cur: Partial<ReleaseFile> | undefined
  const push = () => {
    if (cur?.url && cur.sha512) files.push(cur as ReleaseFile)
  }
  let inFiles = false
  for (const line of text.split(/\r?\n/)) {
    if (/^files:\s*$/.test(line)) {
      inFiles = true
      continue
    }
    if (inFiles && /^\S/.test(line)) {
      inFiles = false
      continue
    }
    if (!inFiles) continue
    const m = line.match(/^\s*(-\s+)?(url|sha512|size):\s*['"]?([^'"\s]+)['"]?\s*$/)
    if (!m) continue
    if (m[1]) {
      push()
      cur = {}
    }
    if (!cur) cur = {}
    if (m[2] === 'size') cur.size = Number(m[3])
    else cur[m[2] as 'url' | 'sha512'] = m[3]
  }
  push()
  return { version, files }
}

/** The zip for this Mac in a feed (the dmg is for people, the zip for updating). */
export function zipFor(feed: ReleaseFeed, arch: string): ReleaseFile | undefined {
  // Only one built for this Mac's processor: an x64 build on an arm64 Mac (or the other way) is not offered.
  return feed.files.find((f) => f.url.endsWith('.zip') && f.url.includes(`-${arch}`))
}

/** Only plain file names from the feed go into the download URL. */
export function isSafeFileName(name: string): boolean {
  return /^[\w.-]+$/.test(name) && !name.startsWith('.')
}
