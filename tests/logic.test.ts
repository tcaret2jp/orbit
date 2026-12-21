import { describe, expect, it } from 'vitest'
import { completionFor, isAwayFromHome, newSwipe, suggest, swipeStep, SWIPE_IDLE_MS, type Swipe } from '../src/shared/logic'
import { actionsFor, commandFor } from '../src/shared/actions'
import { addApp, addSpace, defaultState } from '../src/shared/model'
import type { Suggestion } from '../src/shared/types'

describe('swipeStep', () => {
  const run = (events: [number, number][]) => {
    let s: Swipe = newSwipe()
    const shifts: number[] = []
    for (const [dx, t] of events) {
      const r = swipeStep(s, dx, t)
      s = r.swipe
      if (r.shift) shifts.push(r.shift)
    }
    return shifts
  }
  it('changes space once per gesture, however long the momentum goes on', () => {
    const events: [number, number][] = Array.from({ length: 60 }, (_, i) => [40, 1000 + i * 16])
    expect(run(events)).toEqual([1])
  })
  it('ignores the other direction within the same gesture', () => {
    expect(run([[80, 1000], [80, 1016], [-200, 1032], [-200, 1048]])).toEqual([1])
  })
  it('takes the next gesture after a pause', () => {
    expect(run([[200, 1000], [200, 1016], [-200, 1016 + SWIPE_IDLE_MS + 1]])).toEqual([1, -1])
  })
  it('does nothing for a small nudge', () => {
    expect(run([[30, 1000], [30, 1016]])).toEqual([])
  })
})

describe('isAwayFromHome', () => {
  const home = 'https://mail.google.com/mail/u/0/#inbox'
  it('is home on the landing page, trailing slash or not', () => {
    expect(isAwayFromHome(home, home)).toBe(false)
    expect(isAwayFromHome('https://x.com/home/', 'https://x.com/home')).toBe(false)
  })
  it('is away elsewhere', () => {
    expect(isAwayFromHome(home, 'https://mail.google.com/mail/u/0/#inbox/FMfcg')).toBe(true)
  })
  it('is never away before the landing is known', () => {
    expect(isAwayFromHome(undefined, home)).toBe(false)
  })
})

describe('completionFor', () => {
  const h = (target: string): Suggestion => ({ kind: 'history', target, title: 'Vivaldi', subtitle: 'vivaldi.com' })
  it('completes the host of the first suggestion, keeping what was typed', () => {
    expect(completionFor('vivald', h('https://vivaldi.com/'))).toBe('vivaldi.com')
    expect(completionFor('VIVALD', h('https://www.vivaldi.com/'))).toBe('VIVALDi.com')
  })
  it('completes a path when the host is already typed', () => {
    expect(completionFor('vivaldi.com/i', h('https://vivaldi.com/ios/new'))).toBe('vivaldi.com/ios/new')
  })
  it('completes an app by its name', () => {
    expect(completionFor('gm', { kind: 'app', target: 'a1', title: 'Gmail', subtitle: 'mail.google.com' })).toBe('gmail')
  })
  it('does not complete searches, mismatches or a trailing space', () => {
    expect(completionFor('viv', { kind: 'search', target: 'x', title: 'viv', subtitle: 'Google' })).toBeUndefined()
    expect(completionFor('abc', h('https://vivaldi.com/'))).toBeUndefined()
    expect(completionFor('vivald ', h('https://vivaldi.com/'))).toBeUndefined()
  })
})

describe('command bar actions', () => {
  const base = () => {
    let s = defaultState()
    const a = addApp(s, { name: 'Gmail', url: 'https://mail.google.com/', spaceId: s.activeSpaceId })
    s = a.state
    s = addSpace(s, { name: '仕事', icon: '💼', color: '#fff' }).state
    return { s, appId: a.id }
  }
  it('offers to favorite the current app and maps it to setFavorite', () => {
    const { s, appId } = base()
    const ids = actionsFor(s, appId).map((a) => a.id)
    expect(ids).toContain('favorite')
    expect(commandFor(s, 'favorite', appId)).toEqual({ type: 'setFavorite', appId, favorite: true })
  })
  it('shows actions in suggestions only once something is typed', () => {
    const { s, appId } = base()
    expect(suggest(s, {}, [], '', appId).some((x) => x.kind === 'action')).toBe(false)
    expect(suggest(s, {}, [], 'お気に', appId).some((x) => x.kind === 'action' && x.target === 'favorite')).toBe(true)
  })
  it('switches to another space', () => {
    const { s } = base()
    const other = s.spaces.find((x) => x.id !== s.activeSpaceId)!
    expect(commandFor(s, `space:${other.id}`)).toEqual({ type: 'selectSpace', spaceId: other.id })
  })
})
