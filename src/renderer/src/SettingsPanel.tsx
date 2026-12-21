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
  const pinned = snap?.state.settings.pinnedExtensions ?? []
  const pin = (id: string, on: boolean) => send({ type: 'settings', patch: { pinnedExtensions: on ? [...pinned, id] : pinned.filter((x) => x !== id) } })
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
            <button type="button" class={`pin-toggle ${pinned.includes(e.id) ? 'on' : ''}`} title={pinned.includes(e.id) ? 'ピン留めを外す' : 'ピン留めする'} onClick={() => pin(e.id, !pinned.includes(e.id))}>
              <Icon name="pin" size={14} />
            </button>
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

/** Log in with Google to sync apps, spaces, favorites, settings and history, and to send tabs between computers. */
function Account() {
  const snap = useOrbit()
  const a = snap?.runtime.account
  const [editing, setEditing] = useState<string | undefined>()
  const [name, setName] = useState('')
  if (!a?.configured) return null
  if (a.status !== 'signedIn') {
    return (
      <section class="settings-section">
        <h2>アカウントと同期</h2>
        {a.status === 'signingIn' ? (
          <>
            <p class="note">ブラウザで Google にログインしてください。終わると自動でここに戻ります。</p>
            <button type="button" class="link" onClick={() => send({ type: 'cancelSignIn' })}>
              やめる
            </button>
          </>
        ) : (
          <button type="button" onClick={() => send({ type: 'signIn' })}>
            Google でログイン
          </button>
        )}
        {a.error && <p class="note">{a.error}</p>}
        <p class="note">
          ログインすると、スペース・アプリ・お気に入り・設定・閲覧履歴がほかのコンピュータの Orbit と同じになり、タブをほかのコンピュータに送れます。各アプリのログイン（Cookie）は送りません。
        </p>
      </section>
    )
  }
  const save = () => {
    if (editing && name.trim()) send({ type: 'renameDevice', id: editing, name })
    setEditing(undefined)
  }
  return (
    <section class="settings-section">
      <h2>アカウントと同期</h2>
      <p class="note">
        {a.name ? `${a.name}（${a.email}）` : a.email} でログインしています。
        {a.syncing ? '同期しています…' : a.syncedAt ? `${new Date(a.syncedAt).toLocaleString('ja-JP')} に同期しました。` : ''}
      </p>
      {a.error && <p class="note">{a.error}</p>}
      <div class="ext-add">
        <button type="button" onClick={() => send({ type: 'syncNow' })} disabled={a.syncing}>
          今すぐ同期
        </button>
        <button type="button" onClick={() => send({ type: 'signOut' })}>
          ログアウト
        </button>
      </div>
      <h3>デバイス</h3>
      <div class="ext-list">
        {(a.devices ?? []).map((d) =>
          editing === d.id ? (
            <div class="ext-row" key={d.id}>
              <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && save()} />
              <button type="button" onClick={save}>
                保存
              </button>
            </div>
          ) : (
            <div class="ext-row" key={d.id}>
              <span>
                💻 {d.name}
                {d.self ? '（このコンピュータ）' : ''}
              </span>
              <small>{new Date(d.lastSeen).toLocaleDateString('ja-JP')}</small>
              <button
                type="button"
                onClick={() => {
                  setEditing(d.id)
                  setName(d.name)
                }}
              >
                名前を変える
              </button>
              {!d.self && (
                <button type="button" onClick={() => send({ type: 'removeDevice', id: d.id })}>
                  外す
                </button>
              )}
            </div>
          ),
        )}
      </div>
      <p class="note">タブやアプリを右クリック →「ほかのデバイスに送る」か、⌘T の「どこで開く？」で送れます。届いた側では一時タブになり、通知が出ます。</p>
      <button type="button" class="link" onClick={() => send({ type: 'deleteCloudData' })}>
        アカウントに保存したデータを消す
      </button>
    </section>
  )
}

/** Orbit's own updates, from the public releases repository. */
function Updates({ state }: { state: State }) {
  const snap = useOrbit()
  const u = snap?.runtime.update
  if (!u) return null
  const status: Record<typeof u.status, string> = {
    idle: '',
    checking: '確認しています…',
    upToDate: '最新です。',
    downloading: `${u.version} をダウンロードしています…`,
    ready: `${u.version} の準備ができました。再起動すると入れ替わります（そのまま終了しても次から ${u.version} です）。`,
    error: `うまくいきませんでした：${u.error ?? ''}`,
    unsupported: 'この Orbit は自動ではアップデートできません（アプリケーションフォルダに入れた Orbit だけが入れ替えられます）。',
  }
  return (
    <section class="settings-section">
      <h2>アップデート</h2>
      <p class="note">
        今のバージョン：{u.current}
        {u.checkedAt ? `（${new Date(u.checkedAt).toLocaleString('ja-JP')} に確認）` : ''}
      </p>
      {status[u.status] && <p class="note">{status[u.status]}</p>}
      {u.status === 'ready' ? (
        <button type="button" onClick={() => send({ type: 'restartToUpdate' })}>
          再起動してアップデート
        </button>
      ) : u.status === 'unsupported' ? (
        <button type="button" class="link" onClick={() => send({ type: 'openReleases' })}>
          リリースのページを開く
        </button>
      ) : (
        <button type="button" disabled={u.status === 'checking' || u.status === 'downloading'} onClick={() => send({ type: 'checkUpdate' })}>
          今すぐ確認
        </button>
      )}
      {u.status !== 'unsupported' && (
        <label class="check">
          <input type="checkbox" checked={state.settings.autoUpdate} onChange={(e) => send({ type: 'settings', patch: { autoUpdate: (e.target as HTMLInputElement).checked } })} />
          ときどき自動で確認して、新しいバージョンを用意しておく
        </label>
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
      <Account />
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
      <section class="settings-section">
        <h2>ピクチャ・イン・ピクチャ</h2>
        <label class="check">
          <input type="checkbox" checked={s.autoPip} onChange={(e) => patch({ autoPip: (e.target as HTMLInputElement).checked })} />
          再生中の動画は、ほかのタブに移ると小窓で続ける
        </label>
      </section>
      <DefaultBrowser />
      <Extensions />
      <Updates state={state} />
      <section class="settings-section">
        <h2>ショートカット</h2>
        <p class="note">⌘T（Control+T でも）でコマンドバー。アプリ・タブ・履歴を探し、URL や検索語はどこで開くかを選べます。orbit://settings でこの画面。</p>
      </section>
    </div>
  )
}
