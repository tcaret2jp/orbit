// Orbit's settings, shown as a tab (orbit://settings; chrome://settings and chrome://extensions lead here too).
import { useEffect, useState } from 'preact/hooks'
import type { Command, ExtensionInfo } from '../../shared/ipc'
import type { State } from '../../shared/types'
import { SIDEBAR_MAX, SIDEBAR_MIN } from '../../shared/model'
import { Icon } from './Icon'
import { orbit, useOrbit } from './store'

const send = (cmd: Command) => orbit().send(cmd)

function Extensions() {
  const [list, setList] = useState<ExtensionInfo[]>([])
  const [input, setInput] = useState('')
  const snap = useOrbit()
  const version = snap?.runtime.extensionsVersion
  useEffect(() => {
    void orbit().extensions().then(setList)
  }, [version])
  const add = () => {
    if (input.trim()) send({ type: 'installExtension', idOrUrl: input })
    setInput('')
  }
  return (
    <section id="extensions" class="settings-section">
      <h2>Chrome 拡張機能</h2>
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
          onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && add()}
        />
        <button type="button" onClick={add}>
          追加
        </button>
      </div>
      <button type="button" class="link" onClick={() => send({ type: 'openWebStore' })}>
        Chrome ウェブストアを開く
      </button>
      <p class="note">ウェブストアの「Chrome に追加」からも入れられます。すべてのアプリで使えます。Chrome と同じには動かない拡張機能もあります。</p>
    </section>
  )
}

/** Orbit as the default browser: links clicked in other apps ask where to open, like Switchbar. */
function DefaultBrowser() {
  const snap = useOrbit()
  const on = snap?.runtime.defaultBrowser
  return (
    <section class="settings-section">
      <h2>既定のブラウザ</h2>
      {on ? (
        <p class="note">Orbit が既定のブラウザです。ほかのアプリでリンクを押すと「どこで開く？」の小窓が出ます。選ぶと小窓は閉じます。</p>
      ) : (
        <>
          <button type="button" onClick={() => send({ type: 'makeDefaultBrowser' })}>
            Orbit を既定のブラウザにする
          </button>
          {snap?.runtime.platform === 'darwin' && (
            <button type="button" class="link" onClick={() => send({ type: 'openBrowserSettings' })}>
              うまくいかないときは、システム設定の「デスクトップと Dock」→「デフォルトの Web ブラウザ」で Orbit を選ぶ
            </button>
          )}
          <p class="note">ほかのアプリでリンクを押すたびに、Orbit のどのアプリ（ログイン）か、ほかのどのブラウザで開くかを選べます。</p>
        </>
      )}
    </section>
  )
}

export function SettingsPanel({ state }: { state: State }) {
  const s = state.settings
  const patch = (p: Partial<State['settings']>) => send({ type: 'settings', patch: p })
  return (
    <div class="settings-page">
      <h1>設定</h1>
      <section class="settings-section">
        <h2>通知</h2>
        <label class="check">
          <input type="checkbox" checked={s.muteAll} onChange={(e) => patch({ muteAll: (e.target as HTMLInputElement).checked })} />
          すべての通知をミュート
        </label>
        <label>
          未読の表示
          <select value={s.badgeStyle} onChange={(e) => patch({ badgeStyle: (e.target as HTMLSelectElement).value as 'dot' | 'number' })}>
            <option value="dot">ドット</option>
            <option value="number">数字</option>
          </select>
        </label>
      </section>
      <section class="settings-section">
        <h2>サイドバー</h2>
        <label class="check">
          <input type="checkbox" checked={s.sidebarHidden} onChange={(e) => patch({ sidebarHidden: (e.target as HTMLInputElement).checked })} />
          サイドバーを隠す（⌘S）。隠している間は URL が上のツールバーに出て、左端に寄せるとサイドバーが出てきます
        </label>
        <label>
          幅（{s.sidebarWidth}px）
          <input type="range" min={SIDEBAR_MIN} max={SIDEBAR_MAX} step={10} value={s.sidebarWidth} onInput={(e) => patch({ sidebarWidth: Number((e.target as HTMLInputElement).value) })} />
        </label>
        <p class="note">スペースの色は、サイドバー下のスペースのアイコンを右クリック →「スペースを編集…」で変えられます。</p>
      </section>
      <DefaultBrowser />
      <Extensions />
      <section class="settings-section">
        <h2>ショートカット</h2>
        <p class="note">⌘T（Control+T でも）でコマンドバー。アプリ・タブ・履歴を探し、URL や検索語はどこで開くかを選べます。orbit://settings でこの画面。</p>
      </section>
    </div>
  )
}
