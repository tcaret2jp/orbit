import { describe, expect, it } from 'vitest'
import { decideInstall, isInstalledBundle } from '../src/shared/install'

describe('install check', () => {
  const base = { bundleMark: undefined, fileMark: undefined, hasData: false, writable: true }
  it('marks a fresh install', () => expect(decideInstall(base)).toBe('fresh'))
  it('keeps data from before the marks', () => expect(decideInstall({ ...base, hasData: true })).toBe('adopt'))
  it('is fine when both marks agree', () => expect(decideInstall({ ...base, bundleMark: 'a', fileMark: 'a', hasData: true })).toBe('ok'))
  it('wipes data left by a deleted install', () => {
    expect(decideInstall({ ...base, fileMark: 'a', hasData: true })).toBe('wipe')
    expect(decideInstall({ ...base, bundleMark: 'b', fileMark: 'a', hasData: true })).toBe('wipe')
  })
  it('never wipes from a copy it cannot mark', () => expect(decideInstall({ ...base, fileMark: 'a', hasData: true, writable: false })).toBe('skip'))
  it('never wipes when the bundle mark cannot be read', () => expect(decideInstall({ ...base, bundleMark: null, fileMark: 'a', hasData: true })).toBe('skip'))
  it('checks only copies in an Applications folder', () => {
    expect(isInstalledBundle('/Applications/Orbit 2.app', '/Users/t')).toBe(false)
    expect(isInstalledBundle('/Applications/Orbit.app', '/Users/t')).toBe(true)
    expect(isInstalledBundle('/Users/t/Applications/Orbit.app', '/Users/t')).toBe(true)
    expect(isInstalledBundle('/Volumes/Orbit 0.2.0/Orbit.app', '/Users/t')).toBe(false)
    expect(isInstalledBundle('/Users/t/Developer/orbit/dist/mac-arm64/Orbit.app', '/Users/t')).toBe(false)
    expect(isInstalledBundle('/private/var/folders/x/AppTranslocation/y/d/Orbit.app', '/Users/t')).toBe(false)
  })
})
