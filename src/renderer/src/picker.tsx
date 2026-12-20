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
    const p = new URL(u)
    // A local HTML file: its name.
    if (p.protocol === 'file:') return decodeURIComponent(p.pathname.split('/').pop() ?? '')
    return p.host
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
    box.current?.querySelector('.picker-tile.on')?.scrollIntoView({ block: 'nearest' })
  }, [sel])
  if (!snap) return null
  const apps = orbitPlaces(snap).map((p) => ({
    ...p,
    title: snap.state.apps[p.target.kind === 'app' ? p.target.appId : '']?.name ?? p.title,
    subtitle: p.target.kind === 'app' ? spaceOf(snap.state, p.target.appId) : undefined,
  }))
  // A local HTML file can only go to another browser.
  const file = url.startsWith('file:')
  const places: Place[] = [
    ...(file ? [] : apps),
    ...(file ? [] : [{ key: 'new', group: 'orbit' as const, title: 'アプリとして追加', subtitle: 'Orbit', target: { kind: 'newApp' as const } }]),
    ...browsers.filter((b) => !(file && b.id === 'default')).map((b) => ({ key: `b:${b.id}`, group: 'browser' as const, title: b.name, target: { kind: 'browser' as const, id: b.id } })),
  ]
  const go = (p: Place | undefined) => p && orbit().send({ type: 'pickLink', url, target: p.target })
  // Columns in the grid as laid out now, so ↑↓ move a row and ←→ one tile.
  const cols = () => {
    const grid = box.current?.querySelector('.picker-grid')
    return grid ? Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length) : 1
  }
  const step = (d: number) => setSel((s) => Math.min(Math.max(s + d, 0), places.length - 1))
  return (
    <div
      ref={box}
      class="picker"
      tabIndex={0}
      aria-label={`どこで開く？ ${host(url)}`}
      onKeyDown={(e) => {
        const moves: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols(), ArrowUp: -cols() }
        if (e.key in moves) {
          e.preventDefault()
          step(moves[e.key])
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
      <div class="picker-grid" role="listbox">
        {places.map((p, i) => (
          <div
            key={p.key}
            role="option"
            aria-selected={i === sel}
            class={`picker-tile ${p.group} ${i === sel ? 'on' : ''}`}
            title={p.key === 'new' ? 'Orbit にアプリとして追加して開く' : p.group === 'orbit' ? `${p.title} のログインで開く` : `${p.title} で開く`}
            onMouseEnter={() => setSel(i)}
            onClick={() => go(p)}
          >
            {i < 9 && <span class="picker-key">{i + 1}</span>}
            <span class="picker-icon">
              {p.key === 'new' ? <Icon name="plus" size={22} /> : p.group === 'orbit' ? <Favicon src={p.favicon} label={p.title} size={28} /> : <Icon name="globe" size={24} />}
            </span>
            <span class="picker-name">{p.title}</span>
            <small>{p.subtitle ?? (p.group === 'browser' ? 'ブラウザ' : '')}</small>
          </div>
        ))}
      </div>
    </div>
  )
}

render(<Picker />, document.getElementById('root')!)
