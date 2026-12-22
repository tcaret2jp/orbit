// The overlay above the pages: command bar, add/edit dialogs and the Peek frame.
import { render } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Command } from '../../shared/ipc'
import type { BrowserTarget, OpenTarget, OverlayMode, State, Suggestion } from '../../shared/types'
import { activeSpace, appIdOfView, currentView, internalPage, isColor, isWebUrl, normalizeUrl, SPACE_COLORS, sidebarWidthFor, viewsInSpace } from '../../shared/model'
import { PANE_GAP } from '../../shared/layout'
import { currentPanes } from '../../shared/split'
import { completionFor, looksLikeUrl, searchUrl, SEARCH_ENGINES } from '../../shared/logic'
import { loginOfSuggestion, siteFor, siteLogin, siteSearchTarget, siteSearchUrl, type SearchSite } from '../../shared/sitesearch'
import { Favicon, Icon, LockIcon } from './Icon'
import { ActionButton, useActions } from './Extensions'
import { devicePlaces, orbitPlaces, type Place } from './places'
import { orbit, useOrbit, type Snapshot } from './store'
import './styles.css'

const send = (cmd: Command) => orbit().send(cmd)
const close = () => send({ type: 'closeOverlay' })

const PRESETS: [string, string][] = [
  ['Gmail', 'https://mail.google.com/'],
  ['Google カレンダー', 'https://calendar.google.com/'],
  ['Google ドライブ', 'https://drive.google.com/'],
  ['Slack', 'https://app.slack.com/client'],
  ['Notion', 'https://www.notion.so/'],
  ['X', 'https://x.com/'],
  ['Threads', 'https://www.threads.com/'],
  ['GitHub', 'https://github.com/'],
  ['YouTube', 'https://www.youtube.com/'],
  ['Discord', 'https://discord.com/app'],
  ['Teams', 'https://teams.microsoft.com/'],
  ['Figma', 'https://www.figma.com/'],
]

const COLORS = SPACE_COLORS

/** A URL (typed, a search, or from history) on its way to be opened: where should it go? */
interface Pending {
  url: string
  title: string
}

function WhereStep({ snap, pending, onBack }: { snap: Snapshot; pending: Pending; onBack: () => void }) {
  const [browsers, setBrowsers] = useState<BrowserTarget[]>([])
  const [sel, setSel] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  // Keep the row chosen with the arrow keys in sight.
  useEffect(() => {
    box.current?.querySelector('.result.on')?.scrollIntoView({ block: 'nearest' })
  }, [sel])
  useEffect(() => {
    box.current?.focus()
    void orbit()
      .browsers()
      .then(setBrowsers)
  }, [])
  const url = normalizeUrl(pending.url)
  const web = isWebUrl(url)
  const apps = orbitPlaces(snap)
  const places: Place[] = [
    ...(apps.length || !web
      ? apps
      : [{ key: 'new', group: 'orbit' as const, title: 'Orbit にアプリとして追加して開く', target: { kind: 'newApp' as const } }]),
    // Other browsers only take web pages.
    ...(web ? browsers.map((b) => ({ key: `b:${b.id}`, group: 'browser' as const, title: b.name, target: { kind: 'browser' as const, id: b.id } })) : []),
    ...(web ? devicePlaces(snap) : []),
  ]
  const go = (p: Place | undefined) => p && send({ type: 'openIn', url: pending.url, target: p.target })
  return (
    <div
      ref={box}
      class="panel command where"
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
        } else if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
          e.preventDefault()
          onBack()
        } else if (/^[1-9]$/.test(e.key)) {
          e.preventDefault()
          go(places[Number(e.key) - 1])
        }
      }}
    >
      <div class="where-head">
        <button class="icon" title="戻る (←)" onClick={onBack}>
          <Icon name="back" />
        </button>
        <div class="where-what">
          <strong>どこで開く？</strong>
          <span class="label" title={url}>
            {pending.title}
          </span>
        </div>
      </div>
      <div class="results">
        {places.map((p, i) => (
          <div key={p.key}>
            {(i === 0 || places[i - 1].group !== p.group) && <div class="group">{p.group === 'orbit' ? 'Orbit（アプリごとのログイン）' : p.group === 'device' ? 'ほかのデバイスに送る' : 'ほかのブラウザ'}</div>}
            <div class={`result ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(p)}>
              {p.group === 'orbit' ? <Favicon src={p.favicon} label={p.title} /> : p.group === 'device' ? <span class="device-glyph">💻</span> : <Icon name="globe" />}
              <span class="label">{p.title}</span>
              <small>{i < 9 ? `${p.subtitle ? `${p.subtitle}　` : ''}${i + 1}` : p.subtitle}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

const KIND_LABEL: Partial<Record<Suggestion['kind'], string>> = { app: 'アプリ', tab: 'タブ', history: '履歴', action: '操作' }

function ResultIcon({ it }: { it: Suggestion }) {
  if (it.kind === 'group')
    return (
      <span class="result-set">
        {it.icons?.map((x, i) => (
          <Favicon key={i} src={x.favicon} label={x.label} />
        ))}
      </span>
    )
  if (it.kind === 'history') return <Icon name="history" />
  if (it.kind === 'url') return <Icon name="arrow" />
  if (it.kind === 'search') return <Icon name="search" />
  if (it.kind === 'action') return <span class="action-glyph">{it.glyph}</span>
  return <Favicon src={it.favicon} label={it.title} />
}

/**
 * The command bar (⌘T / Control+T): apps, tabs and history, plus a typed URL or phrase to search.
 * URLs and searches go on to a second step that asks where to open them, like Switchbar.
 * With `editUrl` (clicking the URL) it changes the current tab's URL instead.
 * With `pane` it sits over that empty pane, and what you choose opens there.
 * Tab on a site that can be searched goes into that site's search, whose results open without asking where.
 */
function CommandBar({ snap, editUrl, pane }: { snap: Snapshot; editUrl: boolean; pane?: string }) {
  const { state, runtime } = snap
  const current = runtime.focusedViewId ?? currentView(state)
  const currentUrl = current ? (runtime.views[current]?.url ?? '') : ''
  const [query, setQuery] = useState(editUrl ? currentUrl : '')
  const [items, setItems] = useState<Suggestion[]>([])
  /** The query `items` were found for: Enter never picks results of an older query. */
  const [itemsFor, setItemsFor] = useState<string>()
  const [sel, setSel] = useState(0)
  const [pending, setPending] = useState<Pending>()
  /** The text the first suggestion would fill in, shown selected after what was typed (Arc's autocomplete). */
  const [completion, setCompletion] = useState<string>()
  /** The last edit deleted text: do not complete it back straight away. */
  const deleting = useRef(false)
  /** Searching this site only (Tab), with this login if one was picked; Backspace brings back the text it came from. */
  const [scope, setScope] = useState<{ site: SearchSite; from: string; login?: string }>()
  /** Counts the questions asked: an answer that comes after Tab is not for the site's search field. */
  const asked = useRef(0)
  /** The suggestions from before have folded away: a beat after Tab, so the change of colour is seen. */
  const [folded, setFolded] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('.result.on')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  useEffect(() => {
    if (pending) return
    input.current?.focus()
    if (editUrl) input.current?.select()
  }, [pending])
  useEffect(() => {
    if (!scope) return
    const t = setTimeout(() => setFolded(true), 230)
    return () => clearTimeout(t)
  }, [scope])
  useEffect(() => {
    if (scope) return
    let alive = true
    const mine = ++asked.current
    // When editing the URL and nothing was typed yet, don't search for the whole URL.
    const q = editUrl && query === currentUrl ? '' : query
    void orbit()
      .suggest(q)
      .then((r) => {
        if (!alive || mine !== asked.current) return
        setItems(r)
        setItemsFor(query)
        setSel(0)
        setCompletion(deleting.current || (editUrl && query === currentUrl) ? undefined : completionFor(query, r[0]))
      })
    return () => {
      alive = false
    }
  }, [query, scope])

  // Show the completion: what was typed, then the rest selected, so typing on replaces it.
  // Before the next key can arrive: a fast typist's letter would otherwise land after the completion.
  useLayoutEffect(() => {
    const el = input.current
    if (!el || !completion || document.activeElement !== el) return
    el.value = completion
    el.setSelectionRange(query.length, completion.length)
  }, [completion, query])

  /** Take the completion as typed (→, End, Tab). */
  const accept = () => {
    if (!completion) return false
    const el = input.current
    el?.setSelectionRange(completion.length, completion.length)
    setQuery(completion)
    setCompletion(undefined)
    return true
  }

  // What Tab would search now. In the URL field, not until something is typed.
  const picked = itemsFor === query ? items[sel] : undefined
  const site = scope || (editUrl && query === currentUrl) ? undefined : siteFor(query, picked, sel > 0)

  const enterSite = (to: SearchSite) => {
    asked.current++
    // A page from history was only visited with that login: it counts when you moved to it.
    setScope({ site: to, from: query, login: picked?.kind === 'history' && sel === 0 ? undefined : loginOfSuggestion(state, to, picked) })
    setFolded(false)
    setCompletion(undefined)
    setQuery('')
    input.current?.focus()
  }
  const leaveSite = () => {
    if (!scope) return
    deleting.current = true
    setQuery(scope.from)
    setScope(undefined)
  }
  const searchSite = () => {
    if (!scope) return
    const url = siteSearchUrl(scope.site, query)
    // Into the empty pane, with the site's own login if there is one, else that of the page beside it.
    if (pane) send({ type: 'pick', suggestion: { kind: 'search', target: url, title: query, subtitle: '', appId: siteLogin(state, scope.site, current, scope.login) } })
    else if (editUrl) send({ type: 'navigate', url })
    else send({ type: 'openIn', url, target: siteSearchTarget(state, scope.site, current, scope.login) })
  }

  /** A URL or a search: Orbit's own pages open straight away, anything else asks where. */
  const toOpen = (url: string, title: string) => {
    if (internalPage(url)) send({ type: 'openIn', url, target: { kind: 'newApp' } })
    else setPending({ url, title })
  }

  const choose = (pick: Suggestion) => {
    if (pane) send({ type: 'pick', suggestion: pick })
    else if (pick.kind === 'action') send({ type: 'runAction', id: pick.target })
    else if (editUrl || pick.kind === 'app' || pick.kind === 'tab') send({ type: 'pick', suggestion: pick })
    else toOpen(pick.target, pick.kind === 'url' ? pick.target : pick.title)
  }

  const submit = () => {
    if (scope) return searchSite()
    const pick = itemsFor === query ? items[sel] : undefined
    const typed = query.trim()
    // A completion shown on the first row opens that row, as Arc does.
    if (completion && sel === 0 && pick) return choose(pick)
    // In the URL field, Enter on the first row opens what was typed, in this tab.
    if (editUrl && typed && typed !== currentUrl && sel === 0 && looksLikeUrl(typed)) {
      send({ type: 'navigate', url: typed })
    } else if (pick) {
      choose(pick)
    } else if (editUrl && typed && typed !== currentUrl) {
      send({ type: 'navigate', url: typed })
    } else if (pane && typed) {
      if (looksLikeUrl(typed)) send({ type: 'pick', suggestion: { kind: 'url', target: typed, title: typed, subtitle: '' } })
      // Results for this text are not in yet: take the first of them once they are, not a search for an app's name.
      else void orbit().suggest(typed).then((r) => r[0] && send({ type: 'pick', suggestion: r[0] }))
    } else if (typed && looksLikeUrl(typed)) {
      toOpen(typed, typed)
    } else if (typed && !editUrl && itemsFor !== query) {
      // Results for this text are not in yet: search it (the first engine), as its first row would.
      toOpen(searchUrl(SEARCH_ENGINES[0].id, typed)!, `「${typed}」を ${SEARCH_ENGINES[0].name} で検索`)
    } else {
      close()
    }
  }

  const backdrop = (e: MouseEvent) => e.target === e.currentTarget && close()
  return (
    <div class={`backdrop palette ${pane ? 'in-pane' : ''}`} onMouseDown={backdrop}>
      {/* A fixed-height slot in the middle of the window, so the bar stays put as results come and go. */}
      <div class="palette-slot" style={pane ? overPane(snap, pane) : undefined} onMouseDown={backdrop}>
        {pending ? (
          <WhereStep snap={snap} pending={pending} onBack={() => setPending(undefined)} />
        ) : (
          <div
            class={`panel command ${scope ? 'scoped' : ''} ${scope && folded ? 'glow' : ''}`}
            style={scope ? { '--accent': scope.site.color, '--on-accent': scope.site.on } : undefined}
          >
            <div class="command-input">
              <span class="command-lead">{!scope && items[sel] && itemsFor === query && items[sel].kind !== 'group' ? <ResultIcon it={items[sel]} /> : <Icon name="search" />}</span>
              {scope && <span class="site-pill">{scope.site.name}</span>}
              <input
                ref={input}
                value={completion ?? query}
                placeholder={scope ? '検索…' : pane ? '検索または URL を入力' : editUrl ? 'URL を入力（このタブで開きます）' : 'アプリ・タブ・履歴・操作を探す、URL や検索語を入力'}
                spellcheck={false}
                onInput={(e) => {
                  const t = (e as InputEvent).inputType ?? ''
                  deleting.current = t.startsWith('delete')
                  setCompletion(undefined)
                  setQuery((e.target as HTMLInputElement).value)
                }}
                onKeyDown={(e) => {
                  if (e.isComposing) return
                  if (scope) {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      searchSite()
                    } else if (e.key === 'Backspace' && !query) {
                      e.preventDefault()
                      leaveSite()
                    } else if (e.key === 'Tab') e.preventDefault()
                    return
                  }
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setSel((s) => Math.min(s + 1, items.length - 1))
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setSel((s) => Math.max(s - 1, 0))
                  } else if (e.key === 'Tab') {
                    e.preventDefault()
                    if (site && !e.shiftKey) enterSite(site)
                    else accept()
                  } else if ((e.key === 'ArrowRight' || e.key === 'End') && !e.shiftKey) {
                    // The caret moves to the end on its own; the completion becomes what was typed.
                    accept()
                  } else if (e.key === 'Enter') {
                    e.preventDefault()
                    submit()
                  }
                }}
              />
              {site && (
                <button class="site-hint" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => enterSite(site)}>
                  {site.name} で検索
                  <kbd>Tab</kbd>
                </button>
              )}
            </div>
            {scope && query.trim() && (
              <div class="results">
                <div class="result on" onClick={searchSite}>
                  <Icon name="search" />
                  <span class="label">{query}</span>
                </div>
              </div>
            )}
            {items.length > 0 && !(scope && query.trim()) && (
              <div class={`results ${scope ? 'old' : ''} ${scope && folded ? 'folded' : ''}`} ref={list}>
                {/* Only a pointer that moves picks a row: one resting where the bar opens must not take Enter from the first. */}
                {items.map((it, i) => (
                  <div key={it.kind + it.target} class={`result ${i === sel ? 'on' : ''}`} onMouseMove={(e) => (e.movementX || e.movementY) && setSel(i)} onClick={() => choose(it)}>
                    <ResultIcon it={it} />
                    <span class="label">
                      {it.title}
                      {it.subtitle && it.subtitle !== it.title && it.kind !== 'action' && it.kind !== 'group' && <span class="result-sub"> — {it.subtitle}</span>}
                    </span>
                    {it.kind === 'group' && <small>{it.subtitle}</small>}
                    {KIND_LABEL[it.kind] && <small class="kind">{KIND_LABEL[it.kind]}</small>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** Centred over the pane, as far as the window has room. */
function overPane(snap: Snapshot, pane: string): Record<string, string> {
  const { state, runtime } = snap
  const panes = currentPanes(state)
  const i = Math.max(0, panes.findIndex((p) => p.view === pane))
  const left = state.settings.sidebarHidden ? 8 : sidebarWidthFor(state.settings.sidebarWidth, window.innerWidth)
  const room = window.innerWidth - left - 8 - runtime.panelSpace - PANE_GAP * (panes.length - 1)
  const before = panes.slice(0, i).reduce((a, p) => a + p.w, 0)
  const middle = left + (before + (panes[i]?.w ?? 1) / 2) * room + PANE_GAP * i
  const width = Math.min(520, window.innerWidth - 24)
  return { width: `${width}px`, left: `${Math.max(12, Math.min(middle - width / 2, window.innerWidth - width - 12))}px` }
}

function Dialog({ title, children, onSubmit }: { title: string; children: preact.ComponentChildren; onSubmit: () => void }) {
  return (
    <div class="backdrop center" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <form
        class="panel dialog"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit()
        }}
      >
        <h2>{title}</h2>
        {children}
        <div class="buttons">
          <button type="button" onClick={close}>
            キャンセル
          </button>
          <button type="submit" class="primary">
            保存
          </button>
        </div>
      </form>
    </div>
  )
}

function AppDialog({ state, mode }: { state: State; mode: Extract<OverlayMode, { kind: 'addApp' | 'editApp' }> }) {
  const editing = mode.kind === 'editApp' ? state.apps[mode.appId] : undefined
  const [name, setName] = useState(editing?.name ?? '')
  const [url, setUrl] = useState(editing?.url ?? '')
  const [favorite, setFavorite] = useState(mode.kind === 'addApp' && mode.favorite)
  const [error, setError] = useState('')
  const urlRef = useRef<HTMLInputElement>(null)
  useEffect(() => urlRef.current?.focus(), [])

  const save = () => {
    if (!url.trim()) {
      setError('URL を入力してください')
      return
    }
    if (editing) send({ type: 'updateApp', appId: editing.id, name, url })
    else if (mode.kind === 'addApp') send({ type: 'addApp', name, url, spaceId: mode.spaceId, favorite })
  }

  return (
    <Dialog title={editing ? 'アプリを編集' : 'アプリを追加'} onSubmit={save}>
      <label>
        URL
        <input ref={urlRef} value={url} placeholder="https://mail.google.com" onInput={(e) => (setUrl((e.target as HTMLInputElement).value), setError(''))} />
      </label>
      {error && <p class="error">{error}</p>}
      <label>
        名前
        <input value={name} placeholder="空欄ならサイト名" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </label>
      {!editing && (
        <>
          <label class="check">
            <input type="checkbox" checked={favorite} onChange={(e) => setFavorite((e.target as HTMLInputElement).checked)} />
            お気に入り（全スペースの上段に表示）
          </label>
          <div class="presets">
            {PRESETS.map(([n, u]) => (
              <button
                type="button"
                key={u}
                class={url === u ? 'on' : ''}
                onClick={() => {
                  setUrl(u)
                  setName(n)
                  setError('')
                }}
              >
                {n}
              </button>
            ))}
          </div>
          <p class="note">同じサービスを2つ追加すると、別々のアカウントでログインできます。</p>
        </>
      )}
    </Dialog>
  )
}

/** The last whole character typed or picked, so a picked emoji replaces the old one (flags and families stay whole). */
function lastGrapheme(text: string): string {
  const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text.trim())]
  return parts.length ? parts[parts.length - 1].segment : ''
}

function SpaceDialog({ state, spaceId, platform }: { state: State; spaceId?: string; platform: string }) {
  const editing = spaceId ? state.spaces.find((s) => s.id === spaceId) : undefined
  const [name, setName] = useState(editing?.name ?? '')
  const [icon, setIcon] = useState(editing?.icon ?? '')
  const [color, setColor] = useState(editing?.color ?? COLORS[state.spaces.length % COLORS.length])
  const nameRef = useRef<HTMLInputElement>(null)
  const iconRef = useRef<HTMLInputElement>(null)
  const hasPicker = platform === 'darwin' || platform === 'win32'
  // Editing a space starts at its icon with the emoji picker open, like clicking the icon in Arc.
  useEffect(() => {
    if (editing && hasPicker) pickEmoji()
    else nameRef.current?.focus()
  }, [])
  function pickEmoji() {
    iconRef.current?.focus()
    iconRef.current?.select()
    if (hasPicker) send({ type: 'emojiPanel' })
  }
  const save = () => {
    if (editing) send({ type: 'updateSpace', spaceId: editing.id, name, icon, color })
    else send({ type: 'addSpace', name, icon, color })
  }
  return (
    <Dialog title={editing ? 'スペースを編集' : 'スペースを追加'} onSubmit={save}>
      <div class="space-fields">
        <input
          ref={iconRef}
          class="emoji-field"
          value={icon}
          placeholder="🙂"
          aria-label="アイコン"
          title={hasPicker ? 'クリックで絵文字を選ぶ' : '絵文字か1文字'}
          onClick={pickEmoji}
          onInput={(e) => {
            // Leave a Japanese IME conversion alone until it is confirmed.
            if ((e as InputEvent).isComposing) return
            const el = e.target as HTMLInputElement
            const next = lastGrapheme(el.value)
            el.value = next
            setIcon(next)
          }}
          onCompositionEnd={(e) => {
            const el = e.target as HTMLInputElement
            const next = lastGrapheme(el.value)
            el.value = next
            setIcon(next)
          }}
        />
        <label>
          名前
          <input ref={nameRef} value={name} placeholder="仕事" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
      </div>
      {hasPicker && <p class="note">アイコンをクリックすると絵文字ピッカーが開きます（{platform === 'darwin' ? '⌃⌘Space' : 'Win + .'} でも開けます）。</p>}
      <div class="swatches">
        {COLORS.map((c) => (
          <button type="button" key={c} aria-label={c} title={c} class={c.toLowerCase() === color.toLowerCase() ? 'on' : ''} style={{ background: c }} onClick={() => setColor(c)} />
        ))}
        {/* Any colour at all: the system colour picker. */}
        <label class={`swatch-custom ${COLORS.some((c) => c.toLowerCase() === color.toLowerCase()) ? '' : 'on'}`} title="好きな色を選ぶ">
          <input type="color" value={isColor(color) && color.length === 7 ? color : '#ffffff'} onInput={(e) => setColor((e.target as HTMLInputElement).value)} />
          <span style={{ background: COLORS.some((c) => c.toLowerCase() === color.toLowerCase()) ? undefined : color }}>＋</span>
        </label>
      </div>
      <p class="note">パステルから選ぶか、＋ で好きな色に。</p>
    </Dialog>
  )
}

function PeekFrame({ mode }: { mode: Extract<OverlayMode, { kind: 'peek' }> }) {
  const r = mode.rect
  let host = mode.url
  try {
    host = new URL(mode.url).hostname
  } catch {}
  return (
    <div class="backdrop peek" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="peek-frame" style={{ left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` }}>
        <div class="peek-bar">
          <span class="label" title={mode.url}>
            {mode.title || host}
          </span>
          <button onClick={() => send({ type: 'peekToTab' })} title="タブにする">
            <Icon name="expand" size={14} />
            タブにする
          </button>
          <button onClick={close} title="閉じる (Esc)">
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}

/** Arc's site controls: share, extensions, Picture-in-Picture, camera and microphone, zoom; rarer actions behind "…".
 *  The same popover from the sidebar and the top bar, and the same settings as the settings page. */
function SitePopover({ snap, mode }: { snap: Snapshot; mode: Extract<OverlayMode, { kind: 'site' }> }) {
  const site = snap.runtime.site
  const s = snap.state.settings
  const { actions, partition, tab } = useActions(snap)
  const [copied, setCopied] = useState(false)
  const [more, setMore] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(t)
  }, [copied])
  // The page went away (or is not a web page any more): nothing to set. The site info may arrive just after
  // the popover opens, so only a site that was there and is gone closes it.
  // A page that moves to another site closes it too: what it shows (and would allow) was for the first one.
  const first = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (site && !first.current) first.current = site.origin
    else if (first.current && site?.origin !== first.current) close()
  }, [site?.origin])
  if (!site) return null
  const origin = site.origin
  // Both allowed: on. Only one (a site that asked for just the microphone, say): half on, and a click takes it back.
  const media = site.camera && site.microphone ? 'on' : site.camera || site.microphone ? 'some' : ''
  const left = mode.align === 'left'
  const place = left ? { left: `${mode.x}px` } : { right: `${Math.max(8, window.innerWidth - mode.x)}px` }
  return (
    <div class="backdrop site" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="site-popover" style={{ top: `${mode.y}px`, maxHeight: `calc(100vh - ${mode.y + 8}px)`, ...place }}>
        <button
          class={`share ${copied ? 'done' : ''}`}
          onClick={() => {
            send({ type: 'copyUrl' })
            setCopied(true)
          }}
        >
          <Icon name={copied ? 'check' : 'share'} size={16} />
          {copied ? 'Copied' : 'Share URL'}
        </button>
        <div
          class="ext-band"
          onContextMenuCapture={(e) => {
            const id = (e.target as HTMLElement).closest('button')?.id
            if (!id) return
            e.preventDefault()
            e.stopPropagation()
            send({ type: 'extensionMenu', id })
          }}
        >
          <div class="ext-label">Extensions</div>
          <div class="ext-tiles">
            {partition &&
              tab !== undefined &&
              actions.map((a) => (
                <span key={a.id} class={`ext-tile ${s.pinnedExtensions.includes(a.id) ? 'pinned' : ''}`}>
                  <ActionButton id={a.id} partition={partition} tab={tab} alignment={left ? 'bottom right' : 'bottom left'} onRun={close} />
                  <span class="ext-pin">
                    <Icon name="pin" size={10} />
                  </span>
                </span>
              ))}
            <button class="ext-add" title="ウェブストアで探す" onClick={() => send({ type: 'openWebStore' })}>
              <Icon name="plus" size={18} />
            </button>
          </div>
        </div>
        <div class="site-row">
          <Icon name="pip" size={15} />
          <span class="grow">ピクチャ・イン・ピクチャ</span>
          <button class={`switch ${s.autoPip ? 'on' : ''}`} role="switch" aria-checked={s.autoPip} onClick={() => send({ type: 'settings', patch: { autoPip: !s.autoPip } })} />
        </div>
        <div class="site-row">
          <Icon name="camera" size={15} />
          <span class="grow">カメラとマイク</span>
          <button
            class={`switch ${media}`}
            role="switch"
            aria-checked={media === 'on' ? true : media === 'some' ? 'mixed' : false}
            disabled={!media && !site.mediaAllowed}
            onClick={() => send({ type: 'siteMedia', origin, allow: !media })}
          />
        </div>
        <div class="site-row">
          <Icon name="search" size={15} />
          <span class="grow">表示の大きさ</span>
          <span class="zoom">
            <button onClick={() => send({ type: 'siteZoom', origin, step: -1 })}>
              <Icon name="minus" size={14} />
            </button>
            <button class={`zoom-value ${site.zoom !== 100 ? 'changed' : ''}`} title="100% に戻す" onClick={() => send({ type: 'siteZoom', origin, step: 0 })}>
              {site.zoom}%
            </button>
            <button onClick={() => send({ type: 'siteZoom', origin, step: 1 })}>
              <Icon name="plus" size={14} />
            </button>
          </span>
        </div>
        {more && (
          <div class="site-more">
            <button class="danger" onClick={() => send({ type: 'clearSiteData' })}>
              <Icon name="trash" size={15} />
              このサイトのデータを消す…
            </button>
            <button onClick={() => send({ type: 'openSettings', page: 'extensions' })}>
              <Icon name="puzzle" size={15} />
              拡張機能を管理…
            </button>
          </div>
        )}
        <div class="site-foot">
          <span class={`secure-badge ${site.secure ? '' : 'warn'}`}>
            <LockIcon secure={site.secure} size={13} />
            {site.secure ? 'Secure' : 'Not secure'}
          </span>
          <span class="grow" />
          <button class={`more ${more ? 'open' : ''}`} onClick={() => setMore(!more)}>
            <Icon name="dots" size={18} />
          </button>
        </div>
      </div>
    </div>
  )
}

function Overlay() {
  const snap = useOrbit()
  if (!snap) return null
  document.body.style.setProperty('--space', activeSpace(snap.state).color)
  const mode = snap.overlay
  switch (mode.kind) {
    case 'command':
      return <CommandBar key={`${mode.editUrl}${mode.pane ?? ''}`} snap={snap} editUrl={mode.editUrl} pane={mode.pane} />
    case 'addApp':
    case 'editApp':
      return <AppDialog key={JSON.stringify(mode)} state={snap.state} mode={mode} />
    case 'addSpace':
      return <SpaceDialog key="new" state={snap.state} platform={snap.runtime.platform} />
    case 'editSpace':
      return <SpaceDialog key={mode.spaceId} state={snap.state} spaceId={mode.spaceId} platform={snap.runtime.platform} />
    case 'peek':
      return <PeekFrame mode={mode} />
    case 'site':
      return <SitePopover snap={snap} mode={mode} />
    default:
      return null
  }
}

render(<Overlay />, document.getElementById('root')!)
