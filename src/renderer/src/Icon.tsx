import { useState } from 'preact/hooks'

// Small line icons drawn inline, so the app needs no icon font from the network.
const PATHS: Record<string, string> = {
  sidebar: 'M4 5h16v14H4zM9 5v14',
  back: 'M15 6l-6 6 6 6',
  forward: 'M9 6l6 6-6 6',
  reload: 'M19 12a7 7 0 1 1-2.05-4.95M19 5v4h-4',
  plus: 'M12 5v14M5 12h14',
  close: 'M7 7l10 10M17 7L7 17',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  history: 'M12 8v4l3 2M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  split: 'M4 5h16v14H4zM12 5v14',
  addPane: 'M4 5h16v14H4zM12 5v14M16 10v4M14 12h4',
  folderAdd: 'M3 8a2.5 2.5 0 0 1 2.500-2.500h3.600l2.200 2.300h7.200A2.500 2.500 0 0 1 21 10.300v6.200a2.500 2.500 0 0 1-2.500 2.500h-13A2.500 2.500 0 0 1 3 16.500zM12 11v5M9.500 13.500h5',
  share: 'M12 15V4M8 8l4-4 4 4M6 12v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  pip: 'M4 6h16v12H4zM12 12h6v4h-6z',
  camera: 'M4 8h11v9H4zM15 11l5-3v9l-5-3',
  minus: 'M6 12h12',
  dots: 'M5 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0zM11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0zM17 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0z',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  controls: 'M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM8 9.5h4M15 9.5h1M8 14.5h1M12 14.5h4M13.5 8v3M10.5 13v3',
  star: 'M12 4l2.4 5 5.4.7-4 3.7 1 5.4L12 16.2 7.2 18.8l1-5.4-4-3.7 5.4-.7z',
  puzzle: 'M10 4a2 2 0 0 1 4 0v2h4v4h-2a2 2 0 0 0 0 4h2v4h-4v-2a2 2 0 0 0-4 0v2H6v-4h2a2 2 0 0 0 0-4H6V6h4z',
}

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.globe} />
    </svg>
  )
}

/** Arc's folder: a pale back, and a solid front that tips forward when it is open. */
export function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg class="folder-icon" width="22" height="20" viewBox="0 0 22 20" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true">
      {open ? (
        <>
          <path class="back" d="M2.600 16.500 1.200 4.600A1.600 1.600 0 0 1 2.800 2.800h3.900l2 1.900h6.500a1.600 1.600 0 0 1 1.600 1.400l.3 2.400" />
          <path class="front" d="M6.900 7.300h12.700a1.400 1.400 0 0 1 1.300 1.800l-2.100 7a1.700 1.700 0 0 1-1.600 1.200H4.100a1.400 1.400 0 0 1-1.300-1.800l2.500-7a1.700 1.700 0 0 1 1.600-1.200z" />
        </>
      ) : (
        <>
          <path class="back" d="M2 15.500V4.400a1.700 1.700 0 0 1 1.700-1.700h4l2 1.900h7.100a1.700 1.700 0 0 1 1.700 1.700v9.200" />
          <path class="front" d="M3.700 7h13.100a1.700 1.700 0 0 1 1.700 1.700v6.900a1.700 1.700 0 0 1-1.700 1.700H3.700A1.700 1.700 0 0 1 2 15.600V8.700A1.700 1.700 0 0 1 3.700 7z" />
        </>
      )}
    </svg>
  )
}

/** A site's favicon, or its first letter when there is none yet. */
export function Favicon({ src, label, size = 16 }: { src?: string; label: string; size?: number }) {
  const [broken, setBroken] = useState<string>()
  if (src && broken !== src) {
    return <img class="favicon" src={src} width={size} height={size} alt="" draggable={false} onError={() => setBroken(src)} />
  }
  return (
    <span class="favicon letter" style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.62)}px` }}>
      {label.trim().charAt(0).toUpperCase() || '·'}
    </span>
  )
}

/** The lock just left of the URL: closed for https, open for http. Solid, so it reads at a glance. */
export function LockIcon({ secure, size = 14 }: { secure: boolean; size?: number }) {
  return (
    <svg class={`lock ${secure ? 'secure' : 'insecure'}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true">
      <path d={secure ? 'M7.5 11V8a4.5 4.5 0 0 1 9 0v3' : 'M7.5 11V8a4.5 4.5 0 0 1 8.7-1.6'} />
      <rect x="5" y="10.5" width="14" height="10" rx="2.2" fill="currentColor" stroke="none" />
    </svg>
  )
}
