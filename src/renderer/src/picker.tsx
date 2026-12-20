// The "where to open?" window a link clicked in another app brings up, with Orbit as the default browser.
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { BrowserTarget } from '../../shared/types'
import { Favicon, Icon } from './Icon'
import { orbitPlaces, type Place } from './places'
import { orbit, useOrbit } from './store'
import './styles.css'

const url = new URLSearchParams(location.search).get('url') ?? ''

function host(u: string): string {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}

/** Where each app lives, so two apps with the same name (two logins) can be told apart. */
function spaceOf(state: NonNullable<ReturnType<typeof useOrbit>>['state'], appId: string): string {
  if (state.favoriteIds.includes(appId)) return '⭐ お気に入り'
  const sp = state.spaces.find((s) => s.appIds.includes(appId))
  return sp ? `${sp.icon} ${sp.name}` : ''
}

function Picker() {
  const snap = useOrbit()
  const [browsers, setBrowsers] = useState<BrowserTarget[]>([])
  const [sel, setSel] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void orbit().browsers().then(setBrowsers)
  }, [])
  // The list shows only once Orbit's state has arrived: focus it then, so the keys work straight away.
  const ready = !!snap
  useEffect(() => {
    if (ready) box.current?.focus()
  }, [ready])
  useEffect(() => {
    box.current?.querySelector('.result.on')?.scrollIntoView({ block: 'nearest' })
  }, [sel])
  if (!snap) return null
  const apps = orbitPlaces(snap).map((p) => ({
    ...p,
    title: snap.state.apps[p.target.kind === 'app' ? p.target.appId : '']?.name ?? p.title,
    subtitle: p.target.kind === 'app' ? spaceOf(snap.state, p.target.appId) : undefined,
  }))
  const places: Place[] = [
    ...apps,
    { key: 'new', group: 'orbit', title: 'Orbit にアプリとして追加', target: { kind: 'newApp' } },
    ...browsers.map((b) => ({ key: `b:${b.id}`, group: 'browser' as const, title: b.name, target: { kind: 'browser' as const, id: b.id } })),
  ]
  const go = (p: Place | undefined) => p && orbit().send({ type: 'pickLink', url, target: p.target })
  return (
    <div
      ref={box}
      class="picker"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setSel((s) => Math.min(s + 1, places.length - 1))
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          setSel((s) => Math.max(s - 1, 0))
        } else if (e.key === 'Enter') {
          e.preventDefault()
          go(places[sel])
        } else if (e.key === 'Escape') {
          e.preventDefault()
          orbit().send({ type: 'closePicker' })
        } else if (/^[1-9]$/.test(e.key)) {
          e.preventDefault()
          go(places[Number(e.key) - 1])
        }
      }}
    >
      <div class="picker-head">
        <strong>どこで開く？</strong>
        <span class="picker-url" title={url}>
          {host(url)}
        </span>
      </div>
      <div class="results">
        {places.map((p, i) => (
          <div key={p.key}>
            {(i === 0 || places[i - 1].group !== p.group) && <div class="group">{p.group === 'orbit' ? 'Orbit（アプリごとのログイン）' : 'ほかのブラウザ'}</div>}
            <div class={`result ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(p)}>
              {p.key === 'new' ? <Icon name="plus" /> : p.group === 'orbit' ? <Favicon src={p.favicon} label={p.title} /> : <Icon name="globe" />}
              <span class="label">{p.title}</span>
              <small>{[p.subtitle, i < 9 ? String(i + 1) : ''].filter(Boolean).join('　')}</small>
            </div>
          </div>
        ))}
      </div>
      <div class="picker-foot">↑↓ と Enter、数字キーで選ぶ・Esc で閉じる</div>
    </div>
  )
}

render(<Picker />, document.getElementById('root')!)
