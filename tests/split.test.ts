import { describe, expect, it } from 'vitest'
import * as M from '../src/shared/model'
import { suggestForPane } from '../src/shared/logic'
import { groupOf, groupsOf, isFolder, isGroup, paneSpans, tidy, viewsOf, withoutBlanks } from '../src/shared/layout'
import * as S from '../src/shared/split'
import { applyDoc, canon, mergeDocs, sameDoc, snapshot, stateToDoc, type SyncDoc } from '../src/shared/sync'
import type { Item, State } from '../src/shared/types'

/** Apps a b c d e and a favorite f; tabs t u (with a's login) in the first space. */
function setup(): State {
  const app = (id: string, name = id.toUpperCase()) => ({ id, name, url: `https://${id}.example/` })
  return M.normalize({
    apps: Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, app(id)])),
    tabs: { t: { id: 't', appId: 'a', url: 'https://t.example/', title: '(3) Tee' }, u: { id: 'u', appId: 'a', url: 'https://u.example/' }, s: { id: 's', appId: '', url: 'orbit://settings' } },
    spaces: [
      { id: 'one', name: 'One', icon: '1', color: '#fff', appIds: ['a', 'b', 'c', 'd', 'e'], tabIds: ['t', 'u', 's'] },
      { id: 'two', name: 'Two', icon: '2', color: '#fff', appIds: [], tabIds: [] },
    ],
    favoriteIds: ['f'],
    activeSpaceId: 'one',
    activeView: { one: 'a' },
  })
}
const one = (s: State) => s.spaces[0]
/** The arrangement, short: groups as [a b], folders as Name(...). */
const show = (items: Item[]): string =>
  items.map((x) => (isFolder(x) ? `${x.name}${x.open ? '' : '-'}(${show(x.items)})` : isGroup(x) ? `[${x.panes.map((p) => (p.view.startsWith('blank-') ? '_' : p.view)).join(' ')}]` : x)).join(' ')
const pins = (s: State) => show(one(s).layout)
const temps = (s: State) => show(one(s).tabLayout)
const active = (s: State) => M.currentView(s)
const widths = (s: State) => S.currentPanes(s).map((p) => Math.round(p.w * 100))

describe('Split View', () => {
  it('starts as plain rows from an old file, whatever its splitView said', () => {
    expect(pins(setup())).toBe('a b c d e')
    expect(temps(setup())).toBe('t u s')
    expect(pins(M.normalize({ ...setup(), splitView: { one: 'b' } }))).toBe('a b c d e')
  })
  it('joins in the place of the one joined, takes up to four, and the new pane is the one you are in', () => {
    let s = S.joinViews(setup(), 'c', 'a', 1)
    expect([pins(s), active(s), widths(s)]).toEqual(['[a c] b d e', 'c', [50, 50]])
    s = S.joinViews(s, 'b', 'a', 0)
    expect([pins(s), widths(s)]).toEqual(['[b a c] d e', [33, 33, 33]])
    s = S.joinViews(s, 'd', groupsOf(one(s))[0].id, 9)
    expect(pins(s)).toBe('[b a c d] e')
    expect(S.joinViews(s, 'e', 'a', 0)).toBe(s)
    expect(one(s).appIds).toEqual(['b', 'a', 'c', 'd', 'e'])
  })
  it('reorders inside, and moves between Split Views', () => {
    let s = S.joinViews(S.joinViews(setup(), 'b', 'a', 1), 'd', 'c', 1)
    expect(pins(s)).toBe('[a b] [c d] e')
    expect(pins(S.joinViews(s, 'd', 'c', 0))).toBe('[a b] [d c] e')
    s = S.joinViews(s, 'b', 'd', 2)
    expect(pins(s)).toBe('a [c d b] e')
  })
  it('brings every pane back when one of them is picked, and leaves the others alone', () => {
    let s = S.joinViews(setup(), 'b', 'a', 1)
    s = M.selectView(s, 'c')
    expect([S.currentPanes(s).length, pins(s)]).toEqual([1, '[a b] c d e'])
    s = M.selectView(s, 'a')
    expect([S.currentPanes(s).length, active(s)]).toEqual([2, 'a'])
    expect(groupsOf(one(M.selectView(s, 'd')))[0].focus).toBe('a')
  })
  it('closing: an app goes back to a row after it, a tab is gone, the pane beside takes over', () => {
    const s = S.joinViews(S.joinViews(setup(), 'b', 'a', 1), 'c', 'a', 2)
    const x = S.closePane(M.selectView(s, 'b'), 'b')
    expect([pins(x), active(x)]).toEqual(['[a c] b d e', 'c'])
    const y = S.closePane(S.closePane(s, 'c'), 'b')
    expect([pins(y), active(y)]).toEqual(['a b c d e', 'a'])
    const tabs = S.closePane(S.joinViews(setup(), 'u', 't', 1), 'u')
    expect([temps(tabs), active(tabs), tabs.tabs.u]).toEqual(['t s', 't', undefined])
  })
  it('two tabs stay temp tabs; with an app, a tab becomes one and keeps its login', () => {
    let s = S.joinViews(setup(), 'u', 't', 1)
    expect([temps(s), pins(s)]).toEqual(['[t u] s', 'a b c d e'])
    s = S.joinViews(s, 'b', 't', 2)
    expect([temps(s), pins(s), Object.keys(s.tabs)]).toEqual(['s', 'a c d e [t u b]', ['s']])
    expect(s.apps.t).toMatchObject({ name: 'Tee', login: 'a', url: 'https://t.example/' })
    expect(M.appIdOfView(s, 't')).toBe('a')
    expect(M.addTab(s, { appId: 't', url: 'https://x.example' }).state.tabs).toMatchObject(expect.objectContaining({}))
    expect(Object.values(M.addTab(s, { appId: 't', url: 'https://x.example' }).state.tabs).at(-1)?.appId).toBe('a')
  })
  it('closing a tab opened from such an app goes back to it, not to the app whose login it shares', () => {
    const only = M.closeTab(M.closeTab(M.closeTab(S.place(setup(), 't', { list: 'apps' }), 'u'), 's'), 't')
    const { state, id } = M.addTab(only, { appId: 'a', opener: 't', url: 'https://x.example' })
    expect([state.tabs[id].appId, active(M.closeTab(state, id))]).toEqual(['a', 't'])
  })
  it('the settings tab never becomes an app', () => {
    const s = setup()
    expect(S.joinViews(s, 's', 'a', 1)).toBe(s)
    expect(S.place(s, 's', { list: 'apps' })).toBe(s)
    expect(temps(S.joinViews(s, 's', 't', 1))).toBe('[t s] u')
  })
  it('a favorite can be in one; alone again it is only its tile', () => {
    const s = S.joinViews(setup(), 'b', 'f', 1)
    expect(pins(s)).toBe('[f b] a c d e')
    expect(one(s).appIds).not.toContain('f')
    expect(pins(S.closePane(s, 'f'))).toBe('b a c d e')
    expect(pins(S.place(s, 'f', { list: 'apps' }))).toBe('b a c d e')
    // Alone on screen in another space, it leaves this Split View be.
    const there = M.selectView(M.selectSpace({ ...s, favoriteIds: ['f', 'e'] }, 'two'), 'f')
    expect(S.closePane(there, 'f')).toBe(there)
    const both = S.joinViews(there, 'e', 'f', 1)
    expect([pins(both), show(both.spaces[1].layout)]).toEqual([pins(there), '[f e]'])
  })
  it('an app deleted, made a favorite or gone leaves the rest in order', () => {
    const s = S.joinViews(S.joinViews(setup(), 'b', 'a', 1), 'c', 'a', 2)
    const gone = M.removeApp(s, 'c')
    expect([pins(gone), S.currentPanes(gone).length]).toEqual(['[a b] d e', 2])
    expect(pins(M.setFavorite(s, 'b', true))).toBe('[a b c] d e')
    expect(pins(M.setFavorite(M.setFavorite(s, 'b', true), 'b', false))).toBe('[a b c] d e')
  })
  it('deleting an app closes its tabs, but not an app that shares its login', () => {
    let s = S.place(setup(), 't', { list: 'apps' })
    s = M.removeApp(s, 'a')
    expect([pins(s), temps(s)]).toEqual(['b c d e t', 'u s'])
    expect([M.appIdOfView(s, 't'), M.loginApp(s, 'a')?.id]).toEqual(['a', 't'])
    expect(temps(M.normalize(s))).toBe('u s')
    expect(temps(M.removeApp(s, 't'))).toBe('s')
  })
  it('empty pane: beside the one asked for, once, and it leaves no trace', () => {
    const { state: s, id } = S.addPane(S.joinViews(setup(), 'b', 'a', 1), 'a')
    expect([pins(s), active(s)]).toEqual(['[a _ b] c d e', id])
    expect(S.addPane(s).id).toBeUndefined()
    expect([pins(S.closePane(s, id!)), active(S.closePane(s, id!))]).toEqual(['[a b] c d e', 'a'])
    expect([pins(withoutBlanks(s)), pins(M.withoutTabs(s)), M.currentView(M.withoutTabs(s))]).toEqual(['[a b] c d e', '[a b] c d e', 'a'])
    const fav = S.addPane(M.selectView(setup(), 'f'))
    expect([pins(fav.state), pins(S.closePane(fav.state, fav.id!))]).toEqual(['[f _] a b c d e', 'a b c d e'])
  })
  it('filling it', () => {
    const { state: s, id } = S.addPane(setup())
    const filled = S.fillPane(s, id!, 'c')
    expect([pins(filled), active(filled)]).toEqual(['[a c] b d e', 'c'])
    expect(S.fillPane(s, id!, 's')).toBe(s)
    expect(S.fillPane(s, id!, 'a')).toBe(s)
    expect(pins(S.fillPane(s, id!, 't'))).toBe('[a t] b c d e')
  })
  it('suggests other Split Views first, then what is free', () => {
    const { state: s, id } = S.addPane(M.selectView(S.joinViews(setup(), 'c', 'b', 1), 'a'))
    const kinds = (q: string) => suggestForPane(s, {}, [], q, id!).map((x) => (x.kind === 'group' ? 'group' : x.target))
    expect(kinds('')[0]).toBe('group')
    expect(kinds('').slice(1).sort()).toEqual(['d', 'e', 'f', 't', 'u'])
    expect(suggestForPane(s, {}, [], 'hello world', id!).map((x) => x.kind)).toEqual(['search', 'search', 'search'])
  })
  it('widths: dragged, kept in bounds, made even', () => {
    let s = S.joinViews(setup(), 'b', 'a', 1)
    const id = groupsOf(one(s))[0].id
    s = S.resizePanes(s, id, S.dragDivider([0.5, 0.5], 0, 0.2))
    expect(widths(s)).toEqual([70, 30])
    expect(S.dragDivider([0.5, 0.5], 0, 0.9)).toEqual([0.85, expect.closeTo(0.15)])
    expect(widths(S.resizePanes(s, id, [1, 1]))).toEqual([50, 50])
    expect(S.resizePanes(s, id, [NaN, 1])).toBe(s)
    expect(paneSpans(1000, [{ view: 'a', w: 0.3333 }, { view: 'b', w: 0.3333 }, { view: 'c', w: 0.3334 }]).at(-1)).toMatchObject({ x: 673, width: 327 })
  })
})

describe('moving in the sidebar', () => {
  it('rows, Split Views, and a pane out of one', () => {
    const s = S.joinViews(setup(), 'b', 'a', 1)
    const g = groupsOf(one(s))[0].id
    expect(pins(S.place(s, 'e', { list: 'apps', before: 'c' }))).toBe('[a b] e c d')
    expect(pins(S.place(s, g, { list: 'apps' }))).toBe('c d e [a b]')
    const out = S.place(s, 'b', { list: 'apps', before: g })
    expect([pins(out), active(out)]).toEqual(['b a c d e', 'a'])
    expect(S.place(s, 'c', { list: 'apps', before: 'c' })).toBe(s)
  })
  it('a tab above the line becomes an app; an app stays above it', () => {
    expect([pins(S.place(setup(), 't', { list: 'apps', before: 'b' })), temps(S.place(setup(), 't', { list: 'apps' }))]).toEqual(['a t b c d e', 'u s'])
    expect([pins(S.place(setup(), 'a', { list: 'tabs', before: 'u' })), temps(S.place(setup(), 'a', { list: 'tabs' }))]).toEqual(['b c d e a', 't u s'])
    expect(temps(S.place(setup(), 's', { list: 'tabs', before: 't' }))).toBe('s t u')
  })
  it('a favorite off its tile becomes an app here', () => {
    const s = S.place(setup(), 'f', { list: 'apps', before: 'b', unpin: true })
    expect([pins(s), s.favoriteIds]).toEqual(['a f b c d e', []])
    expect(S.place(setup(), 'f', { list: 'apps' }).favoriteIds).toEqual(['f'])
  })
})

describe('folders', () => {
  const made = () => {
    const f = S.addFolder(setup(), 'Work')
    return { id: f.id, s: S.place(S.place(f.state, 'b', { list: f.id }), 'd', { list: f.id, before: 'b' }) }
  }
  it('hold apps and Split Views, open when something goes in, and give everything back', () => {
    const { s, id } = made()
    expect(pins(s)).toBe('a c e Work(d b)')
    const closed = S.updateFolder(s, id, { open: false, name: '  ' })
    expect(pins(closed)).toBe('a c e Work-(d b)')
    expect(pins(S.place(closed, 'a', { list: id }))).toBe('c e Work(d b a)')
    const joined = S.joinViews(s, 'a', 'b', 1)
    expect(pins(joined)).toBe('c e Work(d [b a])')
    expect(pins(S.dissolveFolder(joined, id))).toBe('c e d [b a]')
    expect(pins(S.place(s, id, { list: 'apps', before: 'a' }))).toBe('Work(d b) a c e')
    expect(pins(S.place(s, id, { list: 'tabs' }))).toBe('a c e Work(d b)')
    expect(S.place(s, id, { list: id })).toBe(s)
    expect(M.removeApp(s, 'b').spaces[0].appIds).toEqual(['a', 'c', 'e', 'd'])
  })
  it('closed, still shows where you are', () => {
    const { s, id } = made()
    const f = one(s).layout.find((x) => isFolder(x) && x.id === id)
    if (!isFolder(f)) throw new Error('no folder')
    expect(S.shownIn(f.items, false, 'b')).toEqual(['b'])
    expect(S.shownIn(f.items, false, 'a')).toEqual([])
  })
})

describe('remembering', () => {
  it('a new window brings back Split Views, folders and widths of every space, not the temp ones', () => {
    let s = S.joinViews(setup(), 'b', 'a', 1)
    s = S.resizePanes(s, groupsOf(one(s))[0].id, [0.7, 0.3])
    s = S.place(S.addFolder(s, 'Work').state, 'c', { list: one(S.addFolder(s).state).id })
    s = S.joinViews(s, 'u', 't', 1)
    s = M.selectView(s, 'b')
    const back = M.withoutTabs(M.normalize(JSON.parse(JSON.stringify(s))))
    expect([pins(back), temps(back), active(back), widths(back)]).toEqual(['[a b] c d e Work()', '', 'b', [70, 30]])
    expect(tidy(back)).toEqual(back)
  })
  it('reads junk without falling over', () => {
    const s = M.normalize({ ...setup(), spaces: [{ ...one(setup()), layout: [null, 5, { id: 'g', panes: [null, { view: 'a' }, { view: 'b', w: 'x' }, { view: 'zz' }] }, { id: 'x', items: [{ id: 'y', items: ['c'] }, 'd', 'd'] }, { panes: 1 }], tabLayout: 'x' }] })
    expect(pins(s)).toBe('[a b] (d) c e')
    expect(widths(s)).toEqual([50, 50])
    expect(M.normalize({ ...setup(), activeView: { one: 5, two: {} } }).activeView).toEqual({})
  })
})

describe('sync', () => {
  const arranged = () => {
    const f = S.addFolder(S.joinViews(setup(), 'b', 'a', 1), 'Work')
    return S.place(S.place(f.state, 'd', { list: f.id }), 't', { list: 'apps' })
  }
  it('takes Split Views, folders and shared logins to another computer', () => {
    const s = arranged()
    const other = applyDoc(M.defaultState(), stateToDoc(s, undefined, 5))
    expect(show(other.spaces.find((x) => x.id === 'one')!.layout)).toBe('[a b] c e Work(d) t')
    expect(other.apps.t.login).toBe('a')
    expect(canon([snapshot(other).extras, snapshot(other).apps])).toBe(canon([snapshot(s).extras, snapshot(s).apps]))
  })
  it('applying what was just merged changes nothing, and folders open here stay so', () => {
    const s = S.updateFolder(arranged(), one(arranged()).layout.find(isFolder)?.id ?? '', { open: false })
    const doc = stateToDoc(s, undefined, 5)
    expect(canon(applyDoc(s, doc))).toBe(canon(s))
    const { state: blank } = S.addPane(s)
    expect(canon(applyDoc(blank, doc))).toBe(canon(blank))
    expect(sameDoc(stateToDoc(applyDoc(s, doc), doc, 9), doc)).toBe(true)
  })
  it('taking a Split View apart reaches the other computer', () => {
    const s = S.joinViews(setup(), 'b', 'a', 1)
    const doc = stateToDoc(s, undefined, 5)
    const apart = stateToDoc(S.closePane(s, 'b'), doc, 9)
    expect(pins(applyDoc(s, mergeDocs(doc, apart)))).toBe('a b c d e')
  })
  it('changed here and taken apart there at the same moment: both computers agree', () => {
    const s = S.joinViews(setup(), 'b', 'a', 1)
    const doc = stateToDoc(s, undefined, 5)
    const apart = stateToDoc(S.closePane(s, 'b'), doc, 9)
    const more = stateToDoc(S.joinViews(s, 'c', 'a', 2), doc, 9)
    expect(canon(mergeDocs(apart, more))).toBe(canon(mergeDocs(more, apart)))
  })
  it('a plain new order from the other computer is taken', () => {
    const s = setup()
    const doc = stateToDoc(s, undefined, 5)
    const moved = stateToDoc(S.place(s, 'e', { list: 'apps', before: 'a' }), doc, 9)
    expect(pins(applyDoc(s, mergeDocs(doc, moved)))).toBe('e a b c d')
  })
  it('an Orbit from before this passes the arrangement on untouched', () => {
    const s = arranged()
    const doc = stateToDoc(s, undefined, 5)
    // What the old version does: its own records for live apps, deleted ones passed on as they are.
    const old: SyncDoc = { ...doc, apps: Object.fromEntries(Object.entries(doc.apps).map(([id, r]) => [id, r.del ? r : { t: r.t, d: r.d }])) }
    expect(sameDoc(old, doc)).toBe(true)
    expect(Object.entries(doc.apps).filter(([, r]) => r.del).map(([id]) => id).sort()).toEqual(['layout:one', 'login:t'])
    expect(viewsOf(one(applyDoc(s, old)).layout)).toEqual(viewsOf(one(s).layout))
    expect(groupOf(one(applyDoc(s, old)), 'a')?.panes.length).toBe(2)
  })
})
