import { describe, expect, it } from 'vitest'
import * as M from '../src/shared/model'
import { applyDoc, isPristine, mergeDocs, sameDoc, stateToDoc } from '../src/shared/sync'

const withApp = (name: string, s = M.defaultState()) => M.addApp(s, { name, url: `${name}.com` })

describe('sync', () => {
  it('keeps record times while nothing changes', () => {
    const { state } = withApp('a')
    const d1 = stateToDoc(state, undefined, 100)
    const d2 = stateToDoc(state, d1, 200)
    expect(sameDoc(d1, d2)).toBe(true)
  })

  it('apps added on two computers both stay', () => {
    const base = M.defaultState()
    const doc0 = stateToDoc(base, undefined, 1)
    const a = withApp('a', base)
    const b = withApp('b', base)
    const merged = mergeDocs(stateToDoc(a.state, doc0, 10), stateToDoc(b.state, doc0, 11))
    const s = applyDoc(a.state, merged)
    expect(Object.keys(s.apps).sort()).toEqual([a.id, b.id].sort())
    expect(s.spaces[0].appIds).toContain(a.id)
    expect(s.spaces[0].appIds).toContain(b.id)
  })

  it('a deleted app does not come back from a computer that still has it', () => {
    const { state, id } = withApp('a')
    const doc0 = stateToDoc(state, undefined, 1)
    const deleted = stateToDoc(M.removeApp(state, id), doc0, 10)
    const stale = stateToDoc(state, doc0, 5)
    const s = applyDoc(state, mergeDocs(stale, deleted))
    expect(s.apps[id]).toBeUndefined()
    expect(s.spaces[0].appIds).not.toContain(id)
  })

  it('the newer rename wins and local counts stay', () => {
    let { state, id } = withApp('a')
    state = M.noteOpen(state, id, 5)
    const doc0 = stateToDoc(state, undefined, 1)
    const renamed = stateToDoc(M.updateApp(state, id, { name: 'A2' }), doc0, 10)
    const s = applyDoc(state, mergeDocs(doc0, renamed))
    expect(s.apps[id].name).toBe('A2')
    expect(s.apps[id].opens).toBe(state.apps[id].opens)
  })

  it('a first login lets the account win on the shared Default space, and keeps local apps', () => {
    const remote = M.updateSpace(withApp('r').state, 'space-default', { name: 'Home', icon: '🏠', color: '#ffffff' })
    const remoteDoc = stateToDoc(remote, undefined, 50)
    const local = withApp('l')
    const merged = mergeDocs(stateToDoc(local.state, undefined, 99, 0), remoteDoc)
    const s = applyDoc(local.state, merged)
    expect(s.spaces[0].name).toBe('Home')
    expect(Object.keys(s.apps)).toHaveLength(2)
    expect(s.spaces[0].appIds).toContain(local.id)
  })

  it('an app whose space was deleted elsewhere lands in the first space', () => {
    const base = M.defaultState()
    const sp = M.addSpace(base, { name: 'B' })
    const doc0 = stateToDoc(sp.state, undefined, 1)
    const added = M.addApp(sp.state, { name: 'x', url: 'x.com', spaceId: sp.id })
    const removed = M.removeSpace(sp.state, sp.id)
    const s = applyDoc(removed, mergeDocs(stateToDoc(removed, doc0, 10), stateToDoc(added.state, doc0, 11)))
    expect(s.spaces.map((x) => x.id)).toEqual(['space-default'])
    expect(s.spaces[0].appIds).toContain(added.id)
  })

  it('favorites and settings sync, sidebar width does not', () => {
    let { state, id } = withApp('a')
    const doc0 = stateToDoc(state, undefined, 1)
    let other = M.setFavorite(state, id, true)
    other = { ...other, settings: { ...other.settings, muteAll: true, sidebarWidth: 400 } }
    const s = applyDoc(state, mergeDocs(doc0, stateToDoc(other, doc0, 10)))
    expect(s.favoriteIds).toEqual([id])
    expect(s.settings.muteAll).toBe(true)
    expect(s.settings.sidebarWidth).toBe(state.settings.sidebarWidth)
  })

  it('applying what was just merged changes nothing more', () => {
    const a = withApp('a')
    const doc = stateToDoc(a.state, undefined, 1)
    const s = applyDoc(a.state, doc)
    expect(sameDoc(stateToDoc(s, doc, 2), doc)).toBe(true)
  })

  it('a document back from the database with its keys reordered is still the same', () => {
    const { state } = withApp('a')
    const doc = stateToDoc(state, undefined, 1)
    const reorder = (v: unknown): unknown =>
      v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reorder((v as Record<string, unknown>)[k])])) : v
    const back = reorder(doc) as typeof doc
    expect(sameDoc(stateToDoc(state, back, 99), back)).toBe(true)
  })

  it('knows a new install', () => {
    expect(isPristine(M.defaultState())).toBe(true)
    expect(isPristine(withApp('a').state)).toBe(false)
  })
})
