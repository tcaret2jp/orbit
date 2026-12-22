// Pure helpers for Chrome extensions: which URLs they may open, versions, keyboard shortcuts.

/** A page of an extension that is installed (in the session `installed` looks in). */
export function isInstalledExtensionPage(url: string, installed: (id: string) => boolean): boolean {
  if (!URL.canParse(url)) return false
  const target = new URL(url)
  return (
    target.protocol === 'chrome-extension:' && !target.username && !target.password && !target.port &&
    /^[a-p]{32}$/.test(target.hostname) && installed(target.hostname)
  )
}

/** The extension a page belongs to, if it is an extension's page. */
export function extensionOf(url: string): string | undefined {
  return isInstalledExtensionPage(url, () => true) ? new URL(url).hostname : undefined
}

/** Whether a match pattern ("<all_urls>", "https://*.example.com/*") covers the site of a web page. The path does not count. */
export function patternCovers(pattern: string, url: string): boolean {
  if (!URL.canParse(url)) return false
  const { protocol, hostname, port } = new URL(url)
  if (protocol !== 'http:' && protocol !== 'https:') return false
  if (pattern === '<all_urls>') return true
  const m = /^(\*|https?):\/\/([^/]+)(?:\/.*)?$/.exec(pattern)
  if (!m || (m[1] !== '*' && `${m[1]}:` !== protocol)) return false
  const [, host, at] = /^(.*?)(?::(\d+|\*))?$/.exec(m[2])!
  if (at && at !== '*' && at !== (port || (protocol === 'https:' ? '443' : '80'))) return false
  return host === '*' || host === hostname || (host.startsWith('*.') && (hostname === host.slice(2) || hostname.endsWith(host.slice(1))))
}

/** Whether every site `inner` stands for is one `outer` stands for (a permission asked for, against one held). */
export function patternIncludes(outer: string, inner: string): boolean {
  if (outer === inner || outer === '<all_urls>') return true
  const read = (p: string) => /^(\*|https?):\/\/([^/]+)/.exec(p)
  const [a, b] = [read(outer), read(inner)]
  if (!a || !b || (a[1] !== '*' && a[1] !== b[1])) return false
  const host = b[2].replace(/^\*\./, '')
  return a[2] === '*' || a[2] === b[2] || (a[2].startsWith('*.') && b[2] !== '*' && (host === a[2].slice(2) || host.endsWith(a[2].slice(1))))
}

/** Extension versions have one to four numbers ("8.12.50.20"). */
export function compareExtensionVersions(a: string, b: string): number {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < 4; i++) {
    const d = (x[i] || 0) - (y[i] || 0)
    if (d) return d > 0 ? 1 : -1
  }
  return 0
}

export type LoadReason = 'install' | 'update' | 'startup'

/** Why an extension is being loaded, from the version this login last saw. */
export function loadReason(seen: string | undefined, version: string): LoadReason {
  return seen === undefined ? 'install' : seen === version ? 'startup' : 'update'
}

export interface Shortcut {
  key: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

const KEYS: Record<string, string> = {
  comma: ',', period: '.', space: ' ', up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright', plus: '+', esc: 'escape', return: 'enter',
}

/** Read "Ctrl+Shift+X" (a manifest's suggested key, or a menu's accelerator). On a Mac, Ctrl means ⌘ in a manifest. */
export function parseShortcut(text: string | undefined, mac: boolean): Shortcut | undefined {
  if (!text) return undefined
  const parts = text.replace(/\+\+$/, '+Plus').split('+').map((p) => p.trim().toLowerCase())
  const last = parts.pop()
  if (!last) return undefined
  const out: Shortcut = { key: KEYS[last] ?? last, ctrl: false, alt: false, shift: false, meta: false }
  for (const p of parts) {
    if (p === 'command' || p === 'cmd' || p === 'meta' || p === 'super') out.meta = true
    else if (p === 'ctrl' || p === 'commandorcontrol' || p === 'cmdorctrl') mac ? (out.meta = true) : (out.ctrl = true)
    else if (p === 'macctrl' || p === 'control') out.ctrl = true
    else if (p === 'alt' || p === 'option') out.alt = true
    else if (p === 'shift') out.shift = true
    else return undefined
  }
  return out
}

/** The physical key counts for letters and digits: with Shift or Option the character is another one. */
export function matchesShortcut(s: Shortcut, input: { key: string; code: string; control: boolean; alt: boolean; shift: boolean; meta: boolean }): boolean {
  if (s.ctrl !== input.control || s.alt !== input.alt || s.shift !== input.shift || s.meta !== input.meta) return false
  const code = /^(?:Key|Digit)(.)$/.exec(input.code)?.[1].toLowerCase()
  return input.key.toLowerCase() === s.key || code === s.key
}

export function sameShortcut(a: Shortcut, b: Shortcut): boolean {
  return a.key === b.key && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta
}

/** A manifest text such as "__MSG_appName__", read from the extension's messages. */
export function manifestText(text: string | undefined, messages: Record<string, { message?: string }>): string {
  const key = /^__MSG_(.+)__$/.exec(text ?? '')?.[1].toLowerCase()
  if (!key) return text ?? ''
  return Object.entries(messages).find(([k]) => k.toLowerCase() === key)?.[1]?.message ?? text!
}
