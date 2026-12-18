// Keeps the renderer in step with the main process.
import { useEffect, useState } from 'preact/hooks'
import type { OrbitApi } from '../../shared/ipc'
import type { OverlayMode, RuntimeState, State } from '../../shared/types'

declare global {
  interface Window {
    orbit: OrbitApi
  }
}

export const orbit = (): OrbitApi => window.orbit

export interface Snapshot {
  state: State
  runtime: RuntimeState
  overlay: OverlayMode
}

export function useOrbit(): Snapshot | undefined {
  const [snap, setSnap] = useState<Snapshot>()
  useEffect(() => {
    const api = orbit()
    let alive = true
    void api.init().then((s) => alive && setSnap(s))
    const offs = [
      api.onState((state) => setSnap((p) => p && { ...p, state })),
      api.onRuntime((runtime) => setSnap((p) => p && { ...p, runtime })),
      api.onOverlay((overlay) => setSnap((p) => p && { ...p, overlay })),
    ]
    return () => {
      alive = false
      offs.forEach((off) => off())
    }
  }, [])
  return snap
}

export function hostOf(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
