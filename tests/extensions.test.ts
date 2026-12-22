import { describe, expect, it } from 'vitest'
import { compareExtensionVersions, extensionOf, isInstalledExtensionPage, loadReason, manifestText, matchesShortcut, parseShortcut, patternCovers, patternIncludes } from '../src/shared/extensions'
import { decideOpen } from '../src/shared/logic'

const id = 'aeblfdkhhhdcdjpifhhbdiojplfjncoa'
const page = `chrome-extension://${id}/app/app.html#/page/welcome`

describe('extension pages', () => {
  it('are allowed only for an installed extension', () => {
    expect(isInstalledExtensionPage(page, (x) => x === id)).toBe(true)
    expect(isInstalledExtensionPage(page, () => false)).toBe(false)
    for (const bad of ['file:///tmp/x', 'javascript:void(0)', 'chrome://settings', 'bad', page.replace(id, `user@${id}`)]) expect(isInstalledExtensionPage(bad, () => true)).toBe(false)
    expect(extensionOf(page)).toBe(id)
    expect(extensionOf('https://example.com/')).toBeUndefined()
  })
  it('open from extension pages, never from web pages', () => {
    expect(decideOpen(page, 'foreground-tab')).toBe('deny')
    expect(decideOpen(page, 'foreground-tab', true)).toBe('tab')
    expect(decideOpen(page, 'new-window', true)).toBe('popup')
    expect(decideOpen('file:///etc/passwd', 'foreground-tab', true)).toBe('deny')
  })
})

describe('versions', () => {
  it('compares all four numbers', () => {
    expect(compareExtensionVersions('8.12.50.20', '8.12.50.9')).toBe(1)
    expect(compareExtensionVersions('1.2', '1.2.0.0')).toBe(0)
    expect(compareExtensionVersions('1.9', '1.10')).toBe(-1)
  })
  it('tells an install from an update from a start', () => {
    expect(loadReason(undefined, '1')).toBe('install')
    expect(loadReason('1', '2')).toBe('update')
    expect(loadReason('2', '2')).toBe('startup')
  })
})

describe('shortcuts', () => {
  const press = { key: 'X', code: 'KeyX', control: false, alt: false, shift: true, meta: true }
  it('reads Ctrl as ⌘ on a Mac', () => {
    expect(matchesShortcut(parseShortcut('Command+Shift+X', true)!, press)).toBe(true)
    expect(matchesShortcut(parseShortcut('Ctrl+Shift+X', true)!, press)).toBe(true)
    expect(matchesShortcut(parseShortcut('Ctrl+Shift+X', false)!, press)).toBe(false)
    expect(matchesShortcut(parseShortcut('MacCtrl+Shift+X', true)!, press)).toBe(false)
  })
  it('goes by the key pressed when Option changes the character', () => {
    expect(matchesShortcut(parseShortcut('Alt+Q', true)!, { key: 'œ', code: 'KeyQ', control: false, alt: true, shift: false, meta: false })).toBe(true)
  })
  it('ignores what it cannot read', () => {
    expect(parseShortcut('Hyper+X', true)).toBeUndefined()
    expect(parseShortcut(undefined, true)).toBeUndefined()
  })
})

it('reads names from the messages, whatever the case of the key', () => {
  expect(manifestText('__MSG_appName__', { appname: { message: 'TickTick' } })).toBe('TickTick')
  expect(manifestText('Plain', {})).toBe('Plain')
  expect(manifestText('__MSG_x__', {})).toBe('__MSG_x__')
})

describe('site patterns', () => {
  it('cover the sites they name and no others', () => {
    expect(patternCovers('<all_urls>', 'https://a.com/x')).toBe(true)
    expect(patternCovers('<all_urls>', 'chrome-extension://abc/x')).toBe(false)
    expect(patternCovers('http://*/*', 'https://a.com/')).toBe(false)
    expect(patternCovers('*://*.a.com/*', 'https://a.com/')).toBe(true)
    expect(patternCovers('*://*.a.com/*', 'https://b.a.com/')).toBe(true)
    expect(patternCovers('*://*.a.com/*', 'https://xa.com/')).toBe(false)
    expect(patternCovers('https://a.com:8080/*', 'https://a.com/')).toBe(false)
    expect(patternCovers('nonsense', 'https://a.com/')).toBe(false)
  })
  it('include narrower ones', () => {
    expect(patternIncludes('<all_urls>', 'https://a.com/*')).toBe(true)
    expect(patternIncludes('*://*/*', '<all_urls>')).toBe(false)
    expect(patternIncludes('https://*/*', '<all_urls>')).toBe(false)
    expect(patternIncludes('https://*.a.com/*', 'https://b.a.com/*')).toBe(true)
    expect(patternIncludes('https://*.a.com/*', 'https://*/*')).toBe(false)
    expect(patternIncludes('https://b.a.com/*', 'https://*.a.com/*')).toBe(false)
  })
})
