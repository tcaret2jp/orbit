import { describe, expect, it } from 'vitest'
import * as R from "../src/shared/recommend"
import { placeSatellites } from "../src/renderer/src/Stage"
import * as M from "../src/shared/model"
import {
  addApp,
  addSpace,
  addTab,
  closeTab,
  currentView,
  defaultState,
  moveInList,
  normalize,
  normalizeUrl,
  removeApp,
  removeSpace,
  selectView,
  setFavorite,
  toggleSplit,
  spaceOfView,
  isWebUrl,
} from '../src/shared/model'
import { decideOpen, extensionIdFrom, looksLikeUrl, shouldGoHome, suggest, unreadFromTitle } from '../src/shared/logic'

describe('apps and spaces', () => {
  it('pins a new app in the current space and selects it', () => {
    const { state, id } = addApp(defaultState(), { name: 'X', url: 'x.com' })
    expect(state.apps[id].url).toBe('https://x.com')
    expect(state.spaces[0].appIds).toEqual([id])
    expect(currentView(state)).toBe(id)
  })

  it('favorites show in every space and are not pinned twice', () => {
    let { state, id } = addApp(defaultState(), { name: 'Gmail', url: 'https://mail.google.com' })
    state = setFavorite(state, id, true)
    expect(state.favoriteIds).toEqual([id])
    expect(state.spaces[0].appIds).toEqual([])
    const second = addSpace(state, { name: 'SNS' })
    expect(currentView(second.state, second.id)).toBe(id)
  })

  it('removing an app also closes the tabs it opened', () => {
    let { state, id } = addApp(defaultState(), { name: 'X', url: 'x.com' })
    const t = addTab(state, { appId: id, url: 'https://x.com/a' })
    state = removeApp(t.state, id)
    expect(state.tabs).toEqual({})
    expect(state.spaces[0].tabIds).toEqual([])
  })

  it('keeps the last space', () => {
    const s = defaultState()
    expect(removeSpace(s, s.spaces[0].id).spaces).toHaveLength(1)
  })

  it('removing a space drops apps used only there', () => {
    let s = defaultState()
    const sp = addSpace(s, { name: 'B' })
    const a = addApp(sp.state, { name: 'Only', url: 'a.com', spaceId: sp.id })
    s = removeSpace(a.state, sp.id)
    expect(s.apps[a.id]).toBeUndefined()
    expect(s.activeSpaceId).toBe(s.spaces[0].id)
  })
})

describe('temp tabs', () => {
  it('puts new tabs on top and selects them', () => {
    let { state, id: app } = addApp(defaultState(), { name: 'X', url: 'x.com' })
    const a = addTab(state, { appId: app, url: 'https://x.com/1' })
    const b = addTab(a.state, { appId: app, url: 'https://x.com/2' })
    expect(b.state.spaces[0].tabIds).toEqual([b.id, a.id])
    expect(currentView(b.state)).toBe(b.id)
  })

  it('closing the selected tab selects the next one down, then the one above', () => {
    let { state, id: app } = addApp(defaultState(), { name: 'X', url: 'x.com' })
    const a = addTab(state, { appId: app, url: 'https://x.com/1' })
    const b = addTab(a.state, { appId: app, url: 'https://x.com/2' })
    state = closeTab(b.state, b.id)
    expect(currentView(state)).toBe(a.id)
    state = closeTab(state, a.id)
    expect(currentView(state)).toBe(app)
  })
})

describe('review fixes', () => {
  it('closing the last tab goes back to the app that opened it', () => {
    let s = defaultState()
    const fav = addApp(s, { name: 'Fav', url: 'f.com', favorite: true })
    const b = addApp(fav.state, { name: 'B', url: 'b.com' })
    const t = addTab(b.state, { appId: b.id, url: 'https://b.com/x' })
    s = closeTab(t.state, t.id)
    expect(currentView(s)).toBe(b.id)
  })
  it('drops split and selection that point at removed things', () => {
    let s = defaultState()
    const a = addApp(s, { name: 'A', url: 'a.com' })
    const t = addTab(a.state, { appId: a.id, url: 'https://a.com/1' })
    s = toggleSplit(t.state, a.id)
    s = removeApp(s, a.id)
    expect(s.splitView).toEqual({})
    expect(s.activeView).toEqual({})
  })
  it('finds the space of a view', () => {
    const sp = addSpace(defaultState(), { name: 'B' })
    const a = addApp(sp.state, { name: 'A', url: 'a.com', spaceId: sp.id })
    expect(spaceOfView(a.state, a.id)).toBe(sp.id)
  })
  it('only allows web urls', () => {
    expect(isWebUrl(normalizeUrl('example.com'))).toBe(true)
    expect(isWebUrl(normalizeUrl('localhost:3000'))).toBe(true)
    expect(isWebUrl(normalizeUrl('file:///etc/passwd'))).toBe(false)
    expect(isWebUrl(normalizeUrl('javascript:alert(1)'))).toBe(false)
  })
})

describe('split view', () => {
  it('splits with the previous view and swaps when the other pane is picked', () => {
    let s = defaultState()
    const a = addApp(s, { name: 'A', url: 'a.com' })
    const b = addApp(a.state, { name: 'B', url: 'b.com' })
    s = toggleSplit(b.state, a.id)
    expect(currentView(s)).toBe(b.id)
    expect(s.splitView[s.activeSpaceId]).toBe(a.id)
    s = selectView(s, a.id)
    expect(currentView(s)).toBe(a.id)
    expect(s.splitView[s.activeSpaceId]).toBe(b.id)
    expect(toggleSplit(s).splitView[s.activeSpaceId]).toBeUndefined()
  })
  it('does nothing with a single view', () => {
    const a = addApp(defaultState(), { name: 'A', url: 'a.com' })
    expect(toggleSplit(a.state).splitView).toEqual({})
  })
})

describe('normalize', () => {
  it('drops broken references', () => {
    const s = normalize({ apps: {}, tabs: { t: { id: 't', appId: 'gone', url: 'x' } }, spaces: [{ id: 's', name: 'S', icon: 'S', color: '#fff', appIds: ['gone'], tabIds: ['t'] }] })
    expect(s.tabs).toEqual({})
    expect(s.spaces[0].appIds).toEqual([])
    expect(s.activeSpaceId).toBe('s')
  })
  it('falls back to defaults for junk', () => {
    expect(normalize(null).spaces).toHaveLength(1)
  })
  it('starts from a file of the wrong shape instead of throwing', () => {
    const apps = { a: { id: 'a', name: 'A', url: 'https://a.example', icon: 'A' }, bad: 'x' }
    const s = normalize({
      apps,
      tabs: { t: null, u: { id: 'u', appId: 5, url: 7 } },
      spaces: [null, 'x', { id: 's', name: 'S', icon: 'S', color: '#fff', appIds: 'a', tabIds: [1, 'zz'] }, { name: 'no id' }],
      favoriteIds: 'a',
      activeView: [],
      splitView: 'x',
      settings: 'x',
    })
    expect(s.spaces.map((sp) => sp.id)).toEqual(['s'])
    expect(s.spaces[0].appIds).toEqual([])
    expect(s.spaces[0].tabIds).toEqual([])
    expect(Object.keys(s.apps)).toEqual(['a'])
    expect(s.tabs).toEqual({})
    expect(s.favoriteIds).toEqual([])
    expect(s.activeView).toEqual({})
    expect(s.splitView).toEqual({})
    expect(normalize({ spaces: [null] }).spaces).toHaveLength(1)
  })
  it('keeps a good file as it is', () => {
    const good = { apps: { a: { id: 'a', name: 'A', url: 'https://a.example', icon: 'A' } }, spaces: [{ id: 's', name: 'S', icon: 'S', color: '#fff', appIds: ['a'], tabIds: [] }], favoriteIds: ['a'], activeSpaceId: 's', activeView: { s: 'a' } }
    const s = normalize(good)
    expect(s.spaces[0].appIds).toEqual(['a'])
    expect(s.favoriteIds).toEqual(['a'])
    expect(s.activeView).toEqual({ s: 'a' })
  })
})

describe('helpers', () => {
  it('normalizes urls', () => {
    expect(normalizeUrl(' notion.so ')).toBe('https://notion.so')
    expect(normalizeUrl('http://localhost:3000')).toBe('http://localhost:3000')
  })
  it('moves items', () => {
    expect(moveInList(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
    expect(moveInList(['a', 'b'], 'z', 0)).toEqual(['a', 'b'])
  })
  it('decides where links open', () => {
    expect(decideOpen('https://a.com', 'foreground-tab')).toBe('tab')
    expect(decideOpen('https://a.com', 'background-tab')).toBe('tab')
    expect(decideOpen('https://accounts.google.com', 'new-window')).toBe('popup')
    expect(decideOpen('mailto:a@b.c', 'foreground-tab')).toBe('external')
    expect(decideOpen('file:///etc/passwd', 'foreground-tab')).toBe('deny')
  })
  it('reads unread counts from titles', () => {
    expect(unreadFromTitle('(3) Home / X')).toBe(3)
    expect(unreadFromTitle('Inbox (12) - me@example.com - Gmail')).toBe(12)
    expect(unreadFromTitle('Slack')).toBe(0)
  })
  it('recognizes urls', () => {
    expect(looksLikeUrl('github.com/pulls')).toBe(true)
    expect(looksLikeUrl('hello world')).toBe(false)
    expect(looksLikeUrl('gmail')).toBe(false)
  })
  it('goes home only after leaving the app site', () => {
    expect(shouldGoHome('https://x.com', 'https://x.com/home')).toBe(false)
    expect(shouldGoHome('https://x.com', 'https://t.co/abc')).toBe(true)
  })
})

describe('command bar', () => {
  it('ranks apps, then tabs, then history, then searches', () => {
    let { state, id: gh } = addApp(defaultState(), { name: 'GitHub', url: 'github.com' })
    const t = addTab(state, { appId: gh, url: 'https://github.com/pulls' })
    state = t.state
    const views = { [t.id]: { url: 'https://github.com/pulls', title: 'GitHub pulls', canGoBack: false, canGoForward: false, loading: false, unread: 0 } }
    const res = suggest(state, views, [{ url: 'https://github.com/issues', title: 'Issues', at: 1 }], 'git', gh)
    expect(res.map((r) => r.kind)).toEqual(['app', 'tab', 'history', 'search', 'search', 'search'])
  })
  it('offers to open a typed url in the current app', () => {
    const { state, id } = addApp(defaultState(), { name: 'X', url: 'x.com' })
    const res = suggest(state, {}, [], 'x.com/settings', id)
    expect(res.some((r) => r.kind === 'url' && r.appId === id)).toBe(true)
  })
})

describe('extensions', () => {
  it('reads ids from web store urls', () => {
    const id = 'ddkjiahejlhfcafbddmgiahcphecmpfh'
    expect(extensionIdFrom(id)).toBe(id)
    expect(extensionIdFrom(`https://chromewebstore.google.com/detail/ublock-origin-lite/${id}?hl=ja`)).toBe(id)
    expect(extensionIdFrom('https://example.com/')).toBeUndefined()
  })
})

describe('settings', () => {
  it('keeps only valid values and clamps the sidebar width', () => {
    const s = M.defaultState().settings
    const bad = { topBar: false, theme: 'cosmos', sidebarWidth: 9999, badgeStyle: 'huge', extra: 1 } as unknown as Partial<typeof s>
    const next = M.patchSettings(s, bad)
    expect(next).toEqual({ ...s, sidebarWidth: 440 })
  })

  it('drops the old theme and toolbar settings from a saved state', () => {
    const saved = { ...M.defaultState(), settings: { ...M.defaultState().settings, theme: 'cosmos', topBar: false } }
    expect(Object.keys(M.normalize(saved).settings).sort()).toEqual(['autoPip', 'autoUpdate', 'badgeStyle', 'muteAll', 'pinnedExtensions', 'sidebarHidden', 'sidebarWidth'])
  })

  it('pins only extension ids, once each, in order', () => {
    const s = M.defaultState().settings
    const a = 'a'.repeat(32)
    const b = 'ddkjiahejlhfcafbddmgiahcphecmpfh'
    const pinned = [b, a, b, 'not-an-id', 3] as unknown as string[]
    expect(M.patchSettings(s, { pinnedExtensions: pinned }).pinnedExtensions).toEqual([b, a])
    expect(M.patchSettings(s, { pinnedExtensions: 'x' as unknown as string[] }).pinnedExtensions).toEqual([])
  })

  it('starts with nothing pinned and Picture-in-Picture on, also for a state saved before them', () => {
    const old = { ...M.defaultState(), settings: { badgeStyle: 'dot', muteAll: false, sidebarWidth: 240, sidebarHidden: false, autoUpdate: true } }
    const s = M.normalize(old).settings
    expect(s.pinnedExtensions).toEqual([])
    expect(s.autoPip).toBe(true)
    expect(M.patchSettings(s, { autoPip: false }).autoPip).toBe(false)
  })

  it('shrinks the sidebar in a narrow window but keeps the saved width', () => {
    expect(M.sidebarWidthFor(300, 1280)).toBe(300)
    expect(M.sidebarWidthFor(400, 640)).toBe(640 - M.PAGE_MIN)
    expect(M.sidebarWidthFor(400, 400)).toBe(M.SIDEBAR_MIN)
  })
})

describe('first start', () => {
  it('has one space, 👋 Default, in a pastel colour', () => {
    const s = M.defaultState()
    expect(s.spaces).toHaveLength(1)
    expect(s.spaces[0]).toMatchObject({ name: 'Default', icon: '👋', color: M.SPACE_COLORS[0] })
  })
})

describe('space colours', () => {
  it('accepts any hex colour and refuses anything else', () => {
    const s = M.defaultState()
    const id = s.spaces[0].id
    expect(M.updateSpace(s, id, { color: '#123abc' }).spaces[0].color).toBe('#123abc')
    expect(M.updateSpace(s, id, { color: 'url(x)' }).spaces[0].color).toBe(s.spaces[0].color)
    expect(M.addSpace(s, { name: 'B', color: 'red' }).state.spaces[1].color).toBe(M.SPACE_COLORS[1])
    const broken = { ...s, spaces: [{ ...s.spaces[0], color: 'javascript:1' }] }
    expect(M.normalize(broken).spaces[0].color).toBe(M.SPACE_COLORS[0])
  })

  it('tells light colours from dark ones', () => {
    expect(M.isLightColor('#FBD3E0')).toBe(true)
    expect(M.isLightColor('#1a1a2e')).toBe(false)
  })
})

describe('settings tab', () => {
  it('reads orbit:// and chrome:// settings URLs', () => {
    expect(M.internalPage('orbit://settings')).toBe('settings')
    expect(M.internalPage('chrome://settings/privacy')).toBe('settings')
    expect(M.internalPage('chrome://extensions')).toBe('extensions')
    expect(M.internalPage('orbit://extensions')).toBe('extensions')
    expect(M.internalPage(M.internalUrl('extensions'))).toBe('extensions')
    expect(M.internalPage(M.internalUrl('settings'))).toBe('settings')
    expect(M.internalPage('chrome://gpu')).toBeUndefined()
    expect(M.internalPage('https://settings.example')).toBeUndefined()
    expect(M.isChromeUrl('chrome://gpu')).toBe(true)
    expect(M.isChromeUrl('chrome://settings')).toBe(false)
  })

  it('opens one settings tab and goes back to it', () => {
    const a = M.addApp(M.defaultState(), { name: 'A', url: 'https://a.example' })
    const first = M.openSettingsTab(a.state, 'settings')
    expect(first.created).toBe(true)
    expect(M.currentView(first.state)).toBe(first.id)
    expect(M.appIdOfView(first.state, first.id)).toBeUndefined()
    const back = M.selectView(first.state, a.id)
    const again = M.openSettingsTab(back, 'extensions')
    expect(again.created).toBe(false)
    expect(again.id).toBe(first.id)
    expect(M.currentView(again.state)).toBe(first.id)
    expect(again.state.tabs[first.id].url).toBe('orbit://settings#extensions')
    expect(Object.keys(again.state.tabs)).toHaveLength(1)
  })
})

describe('command bar search', () => {
  it('offers searches for a phrase and a URL row for a URL', () => {
    const s = M.defaultState()
    const res = suggest(s, {}, [], 'iphone ケース')
    const searches = res.filter((r) => r.kind === 'search')
    expect(searches.map((r) => r.subtitle)).toEqual(['Google', 'Amazon', 'YouTube'])
    expect(searches[0].target).toBe('https://www.google.com/search?q=iphone%20%E3%82%B1%E3%83%BC%E3%82%B9')
    expect(suggest(s, {}, [], 'chrome://settings').some((r) => r.kind === 'url')).toBe(true)
    expect(suggest(s, {}, [], 'example.com').some((r) => r.kind === 'search')).toBe(false)
  })
})

describe('new window', () => {
  it('starts without the temp tabs of the last one', () => {
    const added = M.addApp(M.defaultState(), { name: 'A', url: 'https://a.example' })
    const { state, id } = M.addTab(added.state, { appId: added.id, url: 'https://a.example/x', select: true })
    const fresh = M.withoutTabs(state)
    expect(fresh.tabs).toEqual({})
    expect(fresh.spaces.every((sp) => sp.tabIds.length === 0)).toBe(true)
    expect(Object.values(fresh.activeView)).not.toContain(id)
    expect(fresh.apps).toEqual(state.apps)
  })
})

describe('Orbit screen order and recommendations', () => {
  const day = 86_400_000
  const base = () => {
    let s = M.defaultState()
    const a = M.addApp(s, { name: 'A', url: 'https://a.example/' })
    const b = M.addApp(a.state, { name: 'B', url: 'https://b.example/' })
    const c = M.addApp(b.state, { name: 'Gmail', url: 'https://mail.google.com/mail/u/0/' })
    s = c.state
    return { s, a: a.id, b: b.id, c: c.id }
  }

  it('counts openings and puts the most used first, keeping your order otherwise', () => {
    const { s, a, b, c } = base()
    const now = 100 * day
    expect(M.byUse(s, [a, b, c], now)).toEqual([a, b, c])
    let t = M.noteOpen(s, c, now)
    t = M.noteOpen(t, c, now)
    t = M.noteOpen(t, b, now)
    expect(t.apps[c].opens).toBe(2)
    expect(M.byUse(t, [a, b, c], now)).toEqual([c, b, a])
  })

  it('lets old habits fade, even when an old app is opened once more', () => {
    const { s, a, b } = base()
    let t = s
    for (let i = 0; i < 100; i++) t = M.noteOpen(t, a, 0)
    // Four months later: a is opened once, b a few times.
    t = M.noteOpen(t, a, 120 * day)
    for (let i = 0; i < 8; i++) t = M.noteOpen(t, b, 120 * day)
    expect(t.apps[a].opens).toBe(101)
    expect(M.byUse(t, [a, b], 120 * day)).toEqual([b, a])
  })

  it('recommends only sites you do not have yet', () => {
    const { s } = base()
    const recs = R.recommendationsFor(s, 20)
    expect(recs.find((r) => r.id === 'gmail')).toBeUndefined()
    expect(recs.length).toBe(R.RECOMMENDED.length - 1)
    expect(R.recommendationsFor(s, 0)).toEqual([])
    expect(R.recommendationsFor(s, -3)).toEqual([])
  })

})

describe('placing satellites on the orbits', () => {
  it('fills the inner orbit first, in proportion 2 : 3 : 4, never losing one', () => {
    for (let n = 0; n <= 20; n++) {
      const slots = placeSatellites(n)
      expect(slots.length).toBe(n)
      // in order of use: rings never go back inwards
      for (let i = 1; i < n; i++) expect(slots[i].ring).toBeGreaterThanOrEqual(slots[i - 1].ring)
    }
    const per = (n: number) => [0, 1, 2].map((r) => placeSatellites(n).filter((x) => x.ring === r).length)
    expect(per(9)).toEqual([2, 3, 4])
    expect(per(1)).toEqual([1, 0, 0])
    for (let n = 1; n < 20; n++) expect(per(n)[0]).toBeLessThanOrEqual(per(n + 1)[0])
  })
})

describe('window colour', () => {
  it('is night sky on the Orbit screen and the space colour after it', () => {
    const s = M.defaultState()
    expect(M.windowColor(s, true)).toBe(M.STAGE_BG)
    expect(M.windowColor(s)).toBe(s.spaces[0].color)
  })
})
