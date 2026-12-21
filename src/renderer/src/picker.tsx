// The "where to open?" window a link clicked in another app brings up, with Orbit as the default browser.
// One row of columns: each Orbit space, then each browser profile. One click opens it there.
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { BrowserTarget, OpenTarget } from '../../shared/types'
import { orbit, useOrbit, type Snapshot } from './store'
import './styles.css'

const url = new URLSearchParams(location.search).get('url') ?? ''
// A local HTML file can only go to another browser.
const file = url.startsWith('file:')

function what(u: string): string {
  try {
    const p = new URL(u)
    if (p.protocol === 'file:') return decodeURIComponent(p.pathname.split('/').pop() ?? '')
    return p.host
  } catch {
    return u
  }
}

/** One column: a space (opens in a new tab there) or a browser profile. */
interface Choice {
  key: string
  kind: 'space' | 'browser' | 'device'
  target: OpenTarget
  name: string
  sub?: string
  /** The account signed in to a browser profile. */
  account?: string
  emoji?: string
  color?: string
  icon?: string
  picture?: string
}

function initial(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? '?'
}

/** Spaces with at least one app (a tab there needs an app's login), the one you are in first. */
function spaceChoices(snap: Snapshot): Choice[] {
  const { state } = snap
  return [...state.spaces]
    .sort((a, b) => Number(b.id === state.activeSpaceId) - Number(a.id === state.activeSpaceId))
    .filter((sp) => sp.appIds.some((id) => state.apps[id]))
    .map((sp) => ({ key: `space:${sp.id}`, kind: 'space', target: { kind: 'space', spaceId: sp.id }, name: sp.name, sub: 'Orbit', emoji: sp.icon, color: sp.color }))
}

function browserChoices(list: BrowserTarget[]): Choice[] {
  return list
    .filter((b) => !(file && b.id === 'default'))
    .map((b) => ({
      key: `b:${b.id}`,
      kind: 'browser',
      target: { kind: 'browser', id: b.id },
      name: b.profile ?? b.browserName,
      // A profile says which browser it is (and its account).
      sub: b.profile ? b.browserName : undefined,
      account: b.account,
      icon: b.icon,
      picture: b.picture,
    }))
}

function Picker() {
  const snap = useOrbit()
  const [browsers, setBrowsers] = useState<BrowserTarget[]>([])
  const [sel, setSel] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void orbit().browsers().then(setBrowsers)
  }, [])
  // The window shows once Orbit's state has arrived: focus it then, so the keys work straight away.
  const ready = !!snap
  useEffect(() => {
    if (ready) box.current?.focus()
  }, [ready])
  useEffect(() => {
    box.current?.querySelector('.pk-tile.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [sel])
  if (!snap) return null

  const spaces = file ? [] : spaceChoices(snap)
  // Your other computers (while logged in): the link is sent there.
  const devices: Choice[] = file
    ? []
    : (snap.runtime.account?.devices ?? [])
        .filter((d) => !d.self)
        .map((d) => ({ key: `dev:${d.id}`, kind: 'device', target: { kind: 'device', id: d.id }, name: d.name, sub: 'ほかのデバイス', emoji: '💻' }))
  const choices = [...spaces, ...browserChoices(browsers), ...devices]
  const go = (c: Choice | undefined) => c && orbit().send({ type: 'pickLink', url, target: c.target })

  return (
    <div
      ref={box}
      class="pk"
      tabIndex={0}
      aria-label={`どこで開く？ ${what(url)}`}
      // A mouse wheel scrolls the row sideways when it does not all fit.
      onWheel={(e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) (e.currentTarget as HTMLElement).scrollLeft += e.deltaY
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault()
          const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1
          setSel((s) => Math.min(Math.max(s + d, 0), choices.length - 1))
        } else if (e.key === 'Enter') {
          e.preventDefault()
          go(choices[sel])
        } else if (e.key === 'Escape') {
          e.preventDefault()
          orbit().send({ type: 'closePicker' })
        } else if (/^[1-9]$/.test(e.key)) {
          e.preventDefault()
          go(choices[Number(e.key) - 1])
        }
      }}
    >
      <div class="pk-row" role="listbox">
        {choices.map((c, i) => (
          <button
            type="button"
            role="option"
            aria-selected={i === sel}
            key={c.key}
            class={`pk-tile pk-tile-${c.kind} ${i === sel ? 'on' : ''} ${i > 0 && c.kind !== choices[i - 1].kind ? 'gap' : ''}`}
            title={
              c.kind === 'space'
                ? `Orbit の「${c.name}」で開く`
                : c.kind === 'device'
                  ? `${c.name} に送る`
                  : `${c.sub ? `${c.sub} の ` : ''}${c.name}${c.account ? `（${c.account}）` : ''} で開く`
            }
            onMouseEnter={() => setSel(i)}
            // Tab moves the choice too, so Enter always opens the one that is lit.
            onFocus={() => setSel(i)}
            onClick={() => go(c)}
          >
            {i < 9 && <kbd>{i + 1}</kbd>}
            {c.kind !== 'browser' ? (
              <span class="pk-emoji" style={{ background: c.color ?? 'rgba(127,127,127,.18)' }}>
                {c.emoji}
              </span>
            ) : (
              <span class="pk-browser">
                {c.icon ? <img class="pk-appicon" src={c.icon} alt="" /> : <span class="pk-appicon none" />}
                {c.picture ? <img class="pk-avatar" src={c.picture} alt="" /> : c.sub && <span class="pk-avatar letter">{initial(c.name)}</span>}
              </span>
            )}
            <span class="pk-name">{c.name}</span>
            <small>{c.sub ?? ' '}</small>
            {c.account && <small class="pk-account">{c.account}</small>}
          </button>
        ))}
      </div>
    </div>
  )
}

render(<Picker />, document.getElementById('root')!)
