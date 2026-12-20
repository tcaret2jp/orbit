// The Orbit screen a new window opens on. Each satellite going round the planet is one of your apps:
// point at one and it comes forward with its icon and name; click it and it flies off to its place in the
// sidebar while the deck (sidebar and top bar) assembles around the page.
import { siteOf } from '../../shared/recommend'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Favicon } from './Icon'

/** Star fields drawn as box-shadows, tiled two across and two down so the field can drift sideways forever. */
export function starField(count: number, size: number, seed: number): string {
  let x = seed
  const rand = () => {
    x = (x * 16807) % 2147483647
    return x / 2147483647
  }
  const W = 1600
  const H = 1000
  const dots: string[] = []
  for (let i = 0; i < count; i++) {
    const px = Math.round(rand() * W)
    const py = Math.round(rand() * H)
    const a = (0.35 + rand() * 0.65).toFixed(2)
    const c = `rgba(255,255,255,${a})`
    // Twice across (for the endless drift) and twice down, so tall windows are full of stars too.
    for (const dy of [0, H]) dots.push(`${px}px ${py + dy}px 0 ${size}px ${c}`, `${px + W}px ${py + dy}px 0 ${size}px ${c}`)
  }
  return dots.join(',')
}

const FAR = starField(140, 0, 7)
const MID = starField(60, 0.5, 31)
const NEAR = starField(22, 1, 97)

export interface Satellite {
  id: string
  name: string
  favicon?: string
  unread: number
  /** A recommended app you do not have yet (its address): picking it adds it and opens it. */
  suggest?: string
  /** The space the app lives in (or the favorites), shown on the satellite so you know which app it is. */
  space?: { icon: string; name: string }
}

/** Where a satellite was when you clicked it, so it can fly from there. */
export interface Launch {
  id: string
  name: string
  favicon?: string
  suggest?: string
  x: number
  y: number
}

interface Ring {
  /** Radius across, as a share of the system's size. */
  r: number
  tilt: number
  /** Seconds per turn: slow enough to point at. */
  period: number
  color: string
}

const RINGS: Ring[] = [
  { r: 0.2, tilt: -12, period: 46, color: '#ffe7a8' },
  { r: 0.3, tilt: 8, period: 70, color: '#9fe3ff' },
  { r: 0.4, tilt: -20, period: 96, color: '#ffb3d1' },
]
const FLAT = 0.3
const DEG = Math.PI / 180

/** Spread the apps over the rings, evenly spaced on each, inner ring first. */
export function placeSatellites(count: number): { ring: number; phase: number }[] {
  // Satellites come in order of use, so the first ones take the inner orbit. Each orbit holds a share that
  // grows with its size (2 : 3 : 4); what is left over goes to the inner orbits, so they are never empty.
  const weights = [2, 3, 4]
  const perRing = weights.map((w) => Math.floor((count * w) / 9))
  for (let k = perRing.reduce((a, b) => a + b, 0), ring = 0; k < count; k++, ring++) perRing[ring % weights.length]++
  const out: { ring: number; phase: number }[] = []
  perRing.forEach((n, ring) => {
    for (let j = 0; j < n; j++) out.push({ ring, phase: (j / n + ring * 0.17) % 1 })
  })
  return out
}

/** Half an orbit: the back half (top of the ellipse) is drawn behind the planet, the front half over it. */
function ringPath(rx: number, ry: number, half: 'back' | 'front'): string {
  return half === 'front' ? `M ${rx},0 A ${rx},${ry} 0 0,1 ${-rx},0` : `M ${-rx},0 A ${rx},${ry} 0 0,1 ${rx},0`
}

export function Stage({
  satellites,
  launching,
  hint,
  onLaunch,
}: {
  satellites: Satellite[]
  launching: boolean
  hint: string
  onLaunch?: (l: Launch) => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [hover, setHover] = useState<string>()
  const [chosen, setChosen] = useState<string>()
  const els = useRef(new Map<string, HTMLButtonElement>())
  // Each satellite's angle; the one under the pointer stops where it is.
  const angles = useRef(new Map<string, number>())
  const hoverRef = useRef<string | undefined>(undefined)
  hoverRef.current = hover

  useEffect(() => {
    const el = root.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const cx = size.w / 2
  const cy = size.h * 0.44
  const S = Math.min(size.w, size.h * 1.9)
  const planetR = Math.max(30, S * 0.08)
  const slots = placeSatellites(satellites.length)
  const key = satellites.map((s) => s.id).join(',')

  // Move the satellites every frame. Done by hand (not CSS) so one can stop under the pointer
  // and each knows whether it is in front of the planet or behind it.
  useEffect(() => {
    const live = new Set(satellites.map((s) => s.id))
    for (const id of [...angles.current.keys()]) if (!live.has(id)) angles.current.delete(id)
    if (!satellites.length) return
    // With "reduce motion" on, and during the launch, the satellites hold still (placed once per change).
    const still = launching || matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      satellites.forEach((sat, i) => {
        const el = els.current.get(sat.id)
        const slot = slots[i]
        if (!el || !slot) return
        const ring = RINGS[slot.ring]
        let a = angles.current.get(sat.id) ?? (slot.phase + 0.25) * Math.PI * 2
        if (hoverRef.current !== sat.id && !still) a += (dt / ring.period) * Math.PI * 2
        angles.current.set(sat.id, a)
        const rx = ring.r * S
        const ry = rx * FLAT
        const t = ring.tilt * DEG
        const lx = rx * Math.cos(a)
        const ly = ry * Math.sin(a)
        const x = cx + lx * Math.cos(t) - ly * Math.sin(t)
        const y = cy + lx * Math.sin(t) + ly * Math.cos(t)
        const near = (Math.sin(a) + 1) / 2 // 1 = nearest you, 0 = far side
        el.style.setProperty('--x', `${x.toFixed(1)}px`)
        el.style.setProperty('--y', `${y.toFixed(1)}px`)
        el.style.setProperty('--depth', (0.7 + 0.3 * near).toFixed(3))
        el.style.zIndex = near > 0.5 ? '6' : '2'
        el.style.setProperty('--fade', (0.5 + 0.5 * near).toFixed(2))
      })
      if (!still) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [key, launching, cx, cy, S])

  const hoverRing = hover ? slots[satellites.findIndex((s) => s.id === hover)]?.ring : undefined
  const rings = (half: 'back' | 'front') => (
    <svg class={`rings ${half}`} width={size.w} height={size.h} aria-hidden="true">
      {RINGS.map((ring, i) => {
        const rx = ring.r * S
        const lit = hoverRing === i
        return (
          <g key={i} transform={`translate(${cx} ${cy}) rotate(${ring.tilt})`}>
            <path class={`ring ${half} ${lit ? 'lit' : ''}`} d={ringPath(rx, rx * FLAT, half)} style={lit ? { stroke: ring.color } : undefined} />
          </g>
        )
      })}
    </svg>
  )

  const launch = (sat: Satellite, el: HTMLElement) => {
    if (chosen || launching) return
    const body = el.querySelector('.sat-body') ?? el
    const r = body.getBoundingClientRect()
    setChosen(sat.id)
    onLaunch?.({ id: sat.id, name: sat.name, favicon: sat.favicon, suggest: sat.suggest, x: r.left + r.width / 2, y: r.top + r.height / 2 })
  }

  return (
    <div ref={root} class={`stage ${launching ? 'launching' : ''} ${hover ? 'pointing' : ''}`}>
      <div class="stage-drag" />
      <div class="starfield">
        <div class="stars far" style={{ boxShadow: FAR }} />
        <div class="stars mid" style={{ boxShadow: MID }} />
        <div class="stars near" style={{ boxShadow: NEAR }} />
      </div>
      <div class="nebula" />
      <div class="shooting" />

      <div class="system">
        {rings('back')}
        <div class="planet-wrap" style={{ left: `${cx}px`, top: `${cy}px`, width: `${planetR * 2}px`, height: `${planetR * 2}px` }}>
          <div class="planet-air" />
          <div class="planet-body">
            <div class="planet-bands" />
          </div>
        </div>
        {rings('front')}
        {satellites.map((sat, i) => (
          <button
            type="button"
            key={sat.id}
            ref={(el) => {
              if (el) els.current.set(sat.id, el)
              else els.current.delete(sat.id)
            }}
            aria-label={sat.suggest ? `おすすめ：${sat.name} を追加して開く` : `${sat.space ? `${sat.space.name}：` : ''}${sat.name} を開く`}
            class={`sat-app ${sat.suggest ? 'suggested' : ''} ${hover === sat.id ? 'hover' : ''} ${chosen === sat.id ? 'chosen' : ''}`}
            onMouseEnter={() => setHover(sat.id)}
            onMouseLeave={() => setHover((h) => (h === sat.id ? undefined : h))}
            // Tab reaches the satellites too; the focused one stops and comes forward like under the pointer.
            onFocus={() => setHover(sat.id)}
            onBlur={() => setHover((h) => (h === sat.id ? undefined : h))}
            onClick={(e) => launch(sat, e.currentTarget as HTMLElement)}
          >
            <div class="sat-body" style={{ animationDelay: `${0.5 + i * 0.07}s` }}>
              <Favicon src={sat.favicon} label={sat.name} size={20} />
              {sat.space && (
                <span class="sat-space" aria-hidden="true">
                  {sat.space.icon}
                </span>
              )}
              {sat.unread > 0 && <span class="sat-unread" />}
            </div>
            <div class="sat-label">
              {sat.suggest ? <span class="sat-tag">おすすめ</span> : sat.space && <span class="sat-tag sat-tag-space">{sat.space.name}</span>}
              {sat.name}
            </div>
          </button>
        ))}
      </div>

      <div class="wordmark">
        {'Orbit'.split('').map((ch, i) => (
          <span key={i} style={{ animationDelay: `${0.15 + i * 0.08}s` }}>
            {ch}
          </span>
        ))}
      </div>
      <p class="stage-hint">{hint}</p>
      <div class="flash" />
    </div>
  )
}

/**
 * The satellite you picked, flying from the Orbit screen to its icon in the sidebar.
 * The sidebar is still assembling (rotating in), so the target is measured from layout, not from its transform.
 */
export function Flyer({ launch, onDone }: { launch: Launch; onDone: () => void }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let frame = 0
    let tries = 0
    let timer: number | undefined
    let anim: Animation | undefined
    const find = () => {
      const me = el.current
      if (!me) return
      const where = launch.suggest ? `[data-site="${CSS.escape(siteOf(launch.suggest))}"]` : `[data-app="${CSS.escape(launch.id)}"]`
      const target = document.querySelector<HTMLElement>(`${where} .favicon`)
      if (!target && tries++ < 40) {
        frame = requestAnimationFrame(find)
        return
      }
      // A pinned app further down the list is scrolled into view first, so the satellite lands where you can see it.
      target?.closest('[data-app]')?.scrollIntoView({ block: 'nearest' })
      const end = target ? layoutCenter(target) : { x: 40, y: 140 }
      const dx = end.x - launch.x
      const dy = end.y - launch.y
      const lift = Math.min(180, Math.hypot(dx, dy) * 0.4)
      anim = me.animate(
        [
          { transform: 'translate(-50%, -50%) scale(1.6)' },
          { transform: `translate(calc(-50% + ${dx * 0.4}px), calc(-50% + ${dy * 0.4 - lift}px)) scale(1.35) rotate(-10deg)`, offset: 0.42 },
          { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0.62) rotate(0deg)` },
        ],
        { duration: 950, easing: 'cubic-bezier(0.5, 0, 0.25, 1)', fill: 'forwards' },
      )
      anim.onfinish = () => {
        me.classList.add('landed')
        timer = window.setTimeout(onDone, 280)
      }
    }
    frame = requestAnimationFrame(find)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      anim?.cancel()
    }
  }, [launch.id])
  return (
    <div ref={el} class="flyer" style={{ left: `${launch.x}px`, top: `${launch.y}px` }}>
      <div class="sat-body">
        <Favicon src={launch.favicon} label={launch.name} size={20} />
      </div>
    </div>
  )
}

/** An element's centre in the window, ignoring CSS transforms (offset positions are layout-only). */
function layoutCenter(target: HTMLElement): { x: number; y: number } {
  let x = target.offsetWidth / 2
  let y = target.offsetHeight / 2
  let node: HTMLElement | null = target
  while (node) {
    x += node.offsetLeft
    y += node.offsetTop
    const parent = node.offsetParent as HTMLElement | null
    if (parent) {
      x -= parent.scrollLeft
      y -= parent.scrollTop
    }
    node = parent
  }
  return { x, y }
}
