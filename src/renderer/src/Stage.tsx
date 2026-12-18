// The Orbit screen a new window opens on: a planet with satellites going round it, drifting through stars.
// When you open an app it launches: the stars stretch past, the planet rushes in, and the page grows out of the light.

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

interface OrbitDef {
  rx: number
  ry: number
  tilt: number
  /** Seconds per turn. */
  dur: number
  r: number
  color: string
  /** Where on the orbit the satellite starts, as a fraction of a turn. */
  phase: number
}

const ORBITS: OrbitDef[] = [
  { rx: 96, ry: 26, tilt: -14, dur: 7, r: 3.2, color: '#ffe7a8', phase: 0.1 },
  { rx: 140, ry: 40, tilt: 9, dur: 12, r: 4.2, color: '#9fe3ff', phase: 0.55 },
  { rx: 186, ry: 56, tilt: -24, dur: 19, r: 3.6, color: '#ffb3d1', phase: 0.3 },
]

/** One orbit: the half behind the planet is drawn before it, the half in front after it. */
function OrbitHalf({ o, i, side }: { o: OrbitDef; i: number; side: 'back' | 'front' }) {
  const path = `M ${o.rx},0 A ${o.rx},${o.ry} 0 1,1 ${-o.rx},0 A ${o.rx},${o.ry} 0 1,1 ${o.rx},0`
  const clip = `url(#orbit-${side})`
  return (
    <g transform={`rotate(${o.tilt})`}>
      <ellipse class={`ring ${side}`} rx={o.rx} ry={o.ry} clip-path={clip} />
      <g clip-path={clip}>
        <circle class="sat-glow" r={o.r * 3.2} fill={o.color}>
          <animateMotion dur={`${o.dur}s`} begin={`${-o.phase * o.dur}s`} repeatCount="indefinite" {...({ path } as object)} />
        </circle>
        <circle class="sat" r={o.r} fill={o.color}>
          <animateMotion dur={`${o.dur}s`} begin={`${-o.phase * o.dur}s`} repeatCount="indefinite" {...({ path } as object)} />
        </circle>
      </g>
      {side === 'front' && i === 1 && (
        // A faint trail that sweeps round behind the brightest satellite.
        <ellipse class="trail" rx={o.rx} ry={o.ry} clip-path={clip} style={{ animationDuration: `${o.dur}s` }} />
      )}
    </g>
  )
}

export function Stage({ launching, hint }: { launching: boolean; hint: string }) {
  return (
    <div class={`stage ${launching ? 'launching' : ''}`}>
      <div class="starfield">
        <div class="stars far" style={{ boxShadow: FAR }} />
        <div class="stars mid" style={{ boxShadow: MID }} />
        <div class="stars near" style={{ boxShadow: NEAR }} />
      </div>
      <div class="nebula" />
      <div class="shooting" />
      <div class="system">
        <svg viewBox="-220 -150 440 300" aria-hidden="true">
          <defs>
            <clipPath id="orbit-back">
              <rect x={-400} y={-400} width={800} height={400} />
            </clipPath>
            <clipPath id="orbit-front">
              <rect x={-400} y={0} width={800} height={400} />
            </clipPath>
            <radialGradient id="planet-fill" cx="35%" cy="30%" r="75%">
              <stop offset="0%" stop-color="#b9c7ff" />
              <stop offset="45%" stop-color="#5a5fd6" />
              <stop offset="100%" stop-color="#16123f" />
            </radialGradient>
            <radialGradient id="planet-air" r="50%">
              <stop offset="70%" stop-color="#8f9bff" stop-opacity="0.35" />
              <stop offset="100%" stop-color="#8f9bff" stop-opacity="0" />
            </radialGradient>
            <linearGradient id="planet-bands" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#fff" stop-opacity="0" />
              <stop offset="0.42" stop-color="#fff" stop-opacity="0.10" />
              <stop offset="0.5" stop-color="#fff" stop-opacity="0" />
              <stop offset="0.62" stop-color="#fff" stop-opacity="0.08" />
              <stop offset="1" stop-color="#fff" stop-opacity="0" />
            </linearGradient>
            <clipPath id="planet-clip">
              <circle r={46} />
            </clipPath>
          </defs>
          {ORBITS.map((o, i) => (
            <OrbitHalf key={`b${i}`} o={o} i={i} side="back" />
          ))}
          <circle class="air" r={68} fill="url(#planet-air)" />
          <g class="planet">
            <circle r={46} fill="url(#planet-fill)" />
            <g clip-path="url(#planet-clip)">
              <rect class="bands" x={-92} y={-46} width={184} height={92} fill="url(#planet-bands)" />
            </g>
          </g>
          {ORBITS.map((o, i) => (
            <OrbitHalf key={`f${i}`} o={o} i={i} side="front" />
          ))}
        </svg>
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
