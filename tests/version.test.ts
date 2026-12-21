import { describe, expect, it } from 'vitest'
import { compareVersions, isSafeFileName, parseFeed, zipFor } from '../src/shared/version'

describe('versions', () => {
  it('compares', () => {
    expect(compareVersions('0.2.0', '0.1.10')).toBe(1)
    expect(compareVersions('v0.1.1', '0.1.1')).toBe(0)
    expect(compareVersions('0.1.9', '0.1.10')).toBe(-1)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
  })
  it('reads latest-mac.yml', () => {
    const feed = parseFeed(`version: 0.2.1
files:
  - url: Orbit-0.2.1-arm64-mac.zip
    sha512: abc+/=
    size: 100
  - url: Orbit-0.2.1-arm64.dmg
    sha512: def
    size: 200
path: Orbit-0.2.1-arm64-mac.zip
sha512: abc+/=
releaseDate: '2026-12-21T00:00:00.000Z'
`)
    expect(feed?.version).toBe('0.2.1')
    expect(feed?.files).toHaveLength(2)
    expect(zipFor(feed!, 'arm64')).toEqual({ url: 'Orbit-0.2.1-arm64-mac.zip', sha512: 'abc+/=', size: 100 })
  })
  it('rejects odd file names', () => {
    expect(isSafeFileName('Orbit-0.2.1-arm64-mac.zip')).toBe(true)
    expect(isSafeFileName('../x.zip')).toBe(false)
    expect(isSafeFileName('a/b.zip')).toBe(false)
  })
})
