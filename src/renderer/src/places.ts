// The places a URL can open in: an Orbit app (each app is its own login) or another browser.
import type { OpenTarget } from '../../shared/types'
import { activeSpace, appIdOfView, currentView, loginApp, loginOf, viewsInSpace } from '../../shared/model'
import type { Snapshot } from './store'

/** One place the "where to open" step offers. */
export interface Place {
  key: string
  group: 'orbit' | 'browser' | 'device'
  title: string
  subtitle?: string
  favicon?: string
  target: OpenTarget
}

/** The apps to offer, the one you are in first, then this space's, then the rest. Each app is its own login. */
export function orbitPlaces(snap: Snapshot): Place[] {
  const { state, runtime } = snap
  const focused = runtime.focusedViewId ?? currentView(state)
  const here = viewsInSpace(state, activeSpace(state))
    .map((v) => appIdOfView(state, v))
    .filter((a): a is string => !!a)
  const own = focused ? appIdOfView(state, focused) : undefined
  const order = [...new Set([...(own ? [own] : []), ...here, ...Object.keys(state.apps).map((a) => loginOf(state, a))])]
  return order.map((id, i) => ({
    key: `app:${id}`,
    group: 'orbit' as const,
    title: `${loginApp(state, id)?.name ?? ''} のログインで開く`,
    subtitle: i === 0 && own === id ? '今のアプリ・新しいタブ' : '新しいタブ',
    favicon: runtime.views[id]?.favicon ?? loginApp(state, id)?.favicon,
    target: { kind: 'app' as const, appId: id },
  }))
}


/** Your other computers (while logged in): the page is sent there and opens as a tab. */
export function devicePlaces(snap: Snapshot): Place[] {
  return (snap.runtime.account?.devices ?? [])
    .filter((d) => !d.self)
    .map((d) => ({ key: `dev:${d.id}`, group: 'device' as const, title: `${d.name} に送る`, subtitle: 'ほかのデバイス', target: { kind: 'device' as const, id: d.id } }))
}
