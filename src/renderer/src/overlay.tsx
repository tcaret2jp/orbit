// The overlay above the pages: command bar, add/edit dialogs, settings and the Peek frame.
import { render } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Command, ExtensionInfo } from '../../shared/ipc'
import type { OverlayMode, State, Suggestion } from '../../shared/types'
import { activeSpace, currentView } from '../../shared/model'
import { looksLikeUrl } from '../../shared/logic'
import { Favicon, Icon } from './Icon'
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

const COLORS = ['#B8CCD0', '#C9C3EE', '#F3C9B6', '#BFE0C8', '#F2DFA7', '#E9C1D3', '#C6D6F2', '#D9D4CC']

function CommandBar({ snap, editUrl }: { snap: Snapshot; editUrl: boolean }) {
  const { state, runtime } = snap
  const current = currentView(state)
  const currentUrl = current ? (runtime.views[current]?.url ?? '') : ''
  const [query, setQuery] = useState(editUrl ? currentUrl : '')
  const [items, setItems] = useState<Suggestion[]>([])
  const [sel, setSel] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    if (editUrl) input.current?.select()
  }, [])
  useEffect(() => {
    let alive = true
    // When editing the URL and nothing was typed yet, don't search for the whole URL.
    const q = editUrl && query === currentUrl ? '' : query
    void orbit()
      .suggest(q)
      .then((r) => {
        if (!alive) return
        setItems(r)
        setSel(0)
      })
    return () => {
      alive = false
    }
  }, [query])

  const submit = () => {
    const pick = items[sel]
    const typed = query.trim()
    // In the URL field, Enter on the first row opens what was typed, in this app's login.
    if (editUrl && typed && typed !== currentUrl && sel === 0 && looksLikeUrl(typed)) {
      send({ type: 'navigate', url: typed })
    } else if (pick) {
      send({ type: 'pick', suggestion: pick })
    } else if (editUrl && typed && typed !== currentUrl) {
      send({ type: 'navigate', url: typed })
    } else {
      close()
    }
  }

  return (
    <div class="backdrop palette" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      {/* A fixed-height slot in the middle of the window, so the bar stays put as results come and go. */}
      <div class="palette-slot" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="panel command">
        <input
          ref={input}
          value={query}
          placeholder={editUrl ? 'URL を入力（このアプリのログインで開きます）' : 'アプリ・タブ・履歴を探す'}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel((s) => Math.min(s + 1, items.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel((s) => Math.max(s - 1, 0))
            } else if (e.key === 'Enter' && !e.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />
        {items.length > 0 && (
          <div class="results">
            {items.map((it, i) => (
              <div key={it.kind + it.target} class={`result ${i === sel ? 'on' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => send({ type: 'pick', suggestion: it })}>
                {it.kind === 'history' ? <Icon name="history" /> : it.kind === 'url' ? <Icon name="arrow" /> : <Favicon src={it.favicon} label={it.title} />}
                <span class="label">{it.title}</span>
                <small>{it.kind === 'app' ? 'アプリ' : it.kind === 'tab' ? 'タブ' : it.kind === 'history' ? '履歴' : it.subtitle}</small>
              </div>
            ))}
          </div>
        )}
      </div>
      </div>
    </div>
  )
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
          <button type="button" key={c} aria-label={c} class={c === color ? 'on' : ''} style={{ background: c }} onClick={() => setColor(c)} />
        ))}
      </div>
    </Dialog>
  )
}

function Extensions() {
  const [list, setList] = useState<ExtensionInfo[]>([])
  const [input, setInput] = useState('')
  const snap = useOrbit()
  const version = snap?.runtime.extensionsVersion
  useEffect(() => {
    void orbit().extensions().then(setList)
  }, [version])
  return (
    <div class="extensions-settings">
      <label>Chrome 拡張機能</label>
      <div class="ext-list">
        {list.length === 0 && <p class="note">まだありません。</p>}
        {list.map((e) => (
          <div class="ext-row" key={e.id}>
            <Icon name="puzzle" size={14} />
            <span>{e.name}</span>
            <small>{e.version}</small>
            <button type="button" onClick={() => send({ type: 'removeExtension', id: e.id })}>
              削除
            </button>
          </div>
        ))}
      </div>
      <div class="ext-add">
        <input
          value={input}
          placeholder="ウェブストアの URL か ID"
          
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          onClick={() => {
            if (input.trim()) send({ type: 'installExtension', idOrUrl: input })
            setInput('')
          }}
        >
          追加
        </button>
      </div>
      <button type="button" class="link" onClick={() => send({ type: 'openWebStore' })}>
        Chrome ウェブストアを開く
      </button>
      <p class="note">ウェブストアの「Chrome に追加」からも入れられます。すべてのアプリで使えます。Chrome と同じには動かない拡張機能もあります。</p>
    </div>
  )
}

function SettingsDialog({ state }: { state: State }) {
  const s = state.settings
  return (
    <div class="backdrop center" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="panel dialog">
        <h2>設定</h2>
        <label class="check">
          <input type="checkbox" checked={s.muteAll} onChange={(e) => send({ type: 'settings', patch: { muteAll: (e.target as HTMLInputElement).checked } })} />
          すべての通知をミュート
        </label>
        <label>
          見た目
          <select value={s.theme} onChange={(e) => send({ type: 'settings', patch: { theme: (e.target as HTMLSelectElement).value as 'cosmos' | 'arc' } })}>
            <option value="cosmos">探査（宇宙）</option>
            <option value="arc">Arc 風（明るい）</option>
          </select>
        </label>
        <label class="check">
          <input type="checkbox" checked={s.topBar} onChange={(e) => send({ type: 'settings', patch: { topBar: (e.target as HTMLInputElement).checked } })} />
          ツールバーを上に表示（オフで URL 欄をサイドバーに）
        </label>
        <label>
          未読の表示
          <select value={s.badgeStyle} onChange={(e) => send({ type: 'settings', patch: { badgeStyle: (e.target as HTMLSelectElement).value as 'dot' | 'number' } })}>
            <option value="dot">ドット</option>
            <option value="number">数字</option>
          </select>
        </label>
        <label>
          サイドバーの幅
          <input
            type="range"
            min={200}
            max={360}
            step={10}
            value={s.sidebarWidth}
            onInput={(e) => send({ type: 'settings', patch: { sidebarWidth: Number((e.target as HTMLInputElement).value) } })}
          />
        </label>
        <Extensions />
        <div class="buttons">
          <button type="button" class="primary" onClick={close}>
            閉じる
          </button>
        </div>
      </div>
    </div>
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

function Overlay() {
  const snap = useOrbit()
  if (!snap) return null
  const b = document.body
  b.classList.toggle('cosmos', snap.state.settings.theme === 'cosmos')
  b.style.setProperty('--space', activeSpace(snap.state).color)
  const mode = snap.overlay
  switch (mode.kind) {
    case 'command':
      return <CommandBar key={String(mode.editUrl)} snap={snap} editUrl={mode.editUrl} />
    case 'addApp':
    case 'editApp':
      return <AppDialog key={JSON.stringify(mode)} state={snap.state} mode={mode} />
    case 'addSpace':
      return <SpaceDialog key="new" state={snap.state} platform={snap.runtime.platform} />
    case 'editSpace':
      return <SpaceDialog key={mode.spaceId} state={snap.state} spaceId={mode.spaceId} platform={snap.runtime.platform} />
    case 'settings':
      return <SettingsDialog state={snap.state} />
    case 'peek':
      return <PeekFrame mode={mode} />
    default:
      return null
  }
}

render(<Overlay />, document.getElementById('root')!)
