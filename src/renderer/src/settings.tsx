// The settings tab.
import { render } from 'preact'
import { useEffect } from 'preact/hooks'
import { SettingsPanel } from './SettingsPanel'
import { useOrbit } from './store'
import './styles.css'

/** Scroll to the section the URL asks for (orbit://settings#extensions). */
function scrollToHash(): void {
  const id = location.hash.slice(1)
  if (id) document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  else window.scrollTo({ top: 0 })
}

function SettingsRoot() {
  const snap = useOrbit()
  useEffect(() => {
    window.addEventListener('hashchange', scrollToHash)
    return () => window.removeEventListener('hashchange', scrollToHash)
  }, [])
  const ready = !!snap
  useEffect(() => {
    if (ready) requestAnimationFrame(scrollToHash)
  }, [ready])
  if (!snap) return null
  return <SettingsPanel state={snap.state} />
}

render(<SettingsRoot />, document.getElementById('root')!)
