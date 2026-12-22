import { describe, expect, it } from 'vitest'
import { addApp, addSpace, addTab, defaultState, selectSpace } from '../src/shared/model'
import { loginOfSuggestion, SEARCH_SITES, siteFor, siteSearchTarget, siteSearchUrl } from '../src/shared/sitesearch'
import type { Suggestion } from '../src/shared/types'

const site = (id: string) => SEARCH_SITES.find((s) => s.id === id)!
const app = (title: string, subtitle: string): Suggestion => ({ kind: 'app', target: 'a', title, subtitle })

describe('siteFor', () => {
  it('finds a site by its name, address or nickname', () => {
    expect(siteFor('you')?.id).toBe('youtube')
    expect(siteFor('AMAZON.co')?.id).toBe('amazon')
    expect(siteFor('ユーチュ')?.id).toBe('youtube')
    expect(siteFor('twitter')?.id).toBe('x')
  })
  it('offers nothing for other text', () => {
    for (const q of ['', '  ', 'notion', 'youtube music', 'github.com/tcaret2jp']) expect(siteFor(q)).toBeUndefined()
  })
  it('lets the chosen suggestion settle an ambiguous start', () => {
    expect(siteFor('g')?.id).toBe('google')
    expect(siteFor('g', app('Gmail', 'mail.google.com'))?.id).toBe('gmail')
    // Not a site the text does not name, unless you moved to it.
    expect(siteFor('notes', app('Pull requests', 'github.com'))).toBeUndefined()
    expect(siteFor('notes', app('Pull requests', 'github.com'), true)?.id).toBe('github')
  })
})

describe('siteSearchUrl', () => {
  it('encodes the phrase', () => {
    expect(siteSearchUrl(site('youtube'), ' 平岡 & co ')).toBe('https://www.youtube.com/results?search_query=%E5%B9%B3%E5%B2%A1%20%26%20co')
    expect(siteSearchUrl(site('gmail'), 'a/b')).toBe('https://mail.google.com/mail/#search/a%2Fb')
  })
  it('opens the front page with nothing typed', () => {
    expect(siteSearchUrl(site('amazon'), ' ')).toBe('https://www.amazon.co.jp/')
  })
})

describe('siteSearchTarget', () => {
  it('uses the login of the site’s app in this space before one elsewhere', () => {
    let s = defaultState()
    const first = s.activeSpaceId
    const a = addApp(s, { name: 'YouTube 1', url: 'https://www.youtube.com/', spaceId: first })
    const two = addSpace(a.state, { name: '仕事', icon: '💼', color: '#fff' })
    const other = two.state.spaces.find((x) => x.id !== first)!.id
    const b = addApp(two.state, { name: 'YouTube 2', url: 'https://youtube.com/', spaceId: other })
    s = b.state
    expect(siteSearchTarget(selectSpace(s, first), site('youtube'))).toEqual({ kind: 'app', appId: a.id })
    expect(siteSearchTarget(selectSpace(s, other), site('youtube'))).toEqual({ kind: 'app', appId: b.id })
    // The one you are in wins, wherever it is.
    expect(siteSearchTarget(selectSpace(s, first), site('youtube'), b.id)).toEqual({ kind: 'app', appId: b.id })
  })
  it('uses the login of the suggestion you picked', () => {
    const s = defaultState()
    const a = addApp(s, { name: 'YouTube', url: 'https://www.youtube.com/', spaceId: s.activeSpaceId })
    const b = addApp(a.state, { name: 'YouTube 仕事', url: 'https://www.youtube.com/', spaceId: s.activeSpaceId })
    const t = addTab(b.state, { appId: b.id, url: 'https://www.youtube.com/watch' })
    const pick = (kind: Suggestion['kind'], target: string, appId?: string): Suggestion => ({ kind, target, title: '', subtitle: 'youtube.com', appId })
    for (const p of [pick('app', b.id), pick('tab', t.id), pick('history', 'https://www.youtube.com/', b.id)]) {
      const login = loginOfSuggestion(t.state, site('youtube'), p)
      expect(siteSearchTarget(t.state, site('youtube'), a.id, login)).toEqual({ kind: 'app', appId: b.id })
    }
    expect(loginOfSuggestion(t.state, site('github'), pick('app', b.id))).toBeUndefined()
    expect(siteSearchTarget(t.state, site('youtube'), a.id, 'gone')).toEqual({ kind: 'app', appId: a.id })
  })
  it('falls back to the app you are in, also from one of its tabs, then to a new app', () => {
    const empty = { ...defaultState(), apps: {}, tabs: {}, favoriteIds: [] }
    const s = { ...empty, spaces: empty.spaces.map((x) => ({ ...x, appIds: [], tabIds: [] })) }
    expect(siteSearchTarget(s, site('github'))).toEqual({ kind: 'newApp' })
    const a = addApp(s, { name: 'Notion', url: 'https://www.notion.so/', spaceId: s.activeSpaceId })
    const b = addApp(a.state, { name: 'Slack', url: 'https://app.slack.com/', spaceId: s.activeSpaceId })
    const t = addTab(b.state, { appId: b.id, url: 'https://example.com/' })
    expect(siteSearchTarget(t.state, site('github'), t.id)).toEqual({ kind: 'app', appId: b.id })
  })
})
