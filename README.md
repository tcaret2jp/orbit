# Orbit

Web アプリをスペースごとに並べて使うデスクトップアプリ（Electron）。
Biscuit のように**アプリごとにログインが分かれ**、見た目と操作は **Arc ブラウザ**に寄せています。

- 対象：macOS 13 以降（開発は Linux でも可）
- 見た目の基準：[`mock/arc-mockup.html`](mock/arc-mockup.html)

## できること

| 機能 | 操作 |
|---|---|
| スペース（Biscuit のグループ） | サイドバー下のアイコン、⌘1〜9、2本指で横スワイプ、⌘G で追加 |
| アプリ（ログインは別々） | ⌘N で追加。お気に入り（全スペース共通のタイル）か、スペースにピン留め。同じサービスを2つ足せば別アカウント |
| 一時タブ | 新しいタブで開くリンク（⌘クリック、target=_blank）だけが区切り線の下に増える。普通のリンクは同じタブのまま。開いたアプリのログインを引き継ぐ。⌘W で閉じる |
| コマンドバー | ⌘T（Mac は Control+T でも）でアプリ・タブ・履歴を探す。URL や検索語（Google・Amazon・YouTube）は「どこで開く？」で、Orbit のどのアプリのログインか、ほかのブラウザのどのプロフィールかを選ぶ（Switchbar 風。Enter 2回で今のアプリの新しいタブ）。URL 欄のクリックで今のタブの URL を変える |
| 設定 | ⌘, か、コマンドバーに orbit://settings・chrome://settings・chrome://extensions。設定はサイドバーのタブとして開く |
| サイドバー | ⌘S で隠す。隠している間だけ URL が上のツールバーに出て、左端に寄せるとサイドバーがページの上にスライドして出る（離れると戻る）。表示中は URL・🔗・拡張ボタンがサイドバーの上に |
| 見た目 | Arc 風で固定。スペースの色はパステル12色か好きな色（暗い色なら文字は白）。狭いウインドウではサイドバーが縮み、ボタンを減らしてはみ出さない |
| Split View | 最大4画面を横に並べる。サイドバーでは1行にまとまり、並び・幅・今いる画面がそのまま映る。行をページの上かほかの行の真ん中へドラッグ、または ⌘⇧= で空の画面を足して選ぶ。境目のドラッグで幅を変える（ダブルクリックで均等） |
| 並べ替えとフォルダ | 行・Split View・フォルダはドラッグで移動。一時タブを線の上へ移すと、ログインを保ったままスペースのアプリになる。フォルダはスペース名の横のボタンで作り、右クリックで名前の変更と解除。Split View とフォルダはスペースごとに覚え、次回も同じ形で開く（一時タブだけの Split View は残らない） |
| Peek | Shift+クリックでリンクを重ねて表示、Esc で閉じる、「タブにする」 |
| 通知・未読 | ページの通知を OS 通知に。未読はドットか数字、アプリ別ミュート・全体ミュート、Dock バッジ |
| Chrome 拡張機能 | ウェブストアの「Chrome に追加」か、設定タブで URL / ID を入力。ボタンは URL 欄の右。ポップアップ・別ウィンドウ・サイドパネル・ショートカットも使える |
| アカウントと同期 | 設定タブで Google ログイン。スペース・アプリ・お気に入り・設定・閲覧履歴がほかのコンピュータの Orbit と同じになる（各アプリのログイン＝Cookie は送らない） |
| タブを送る | タブ・アプリの右クリック、⌘T・リンクの「どこで開く？」から「ほかのデバイスに送る」。届いた側は一時タブと通知 |
| アップデート | 起動30秒後と6時間ごとに新しい版を確かめて用意し、「再起動してアップデート」か終了時に入れ替わる（設定タブで手動確認・自動確認のオフ） |
| その他 | ⌘[ ⌘] 戻る・進む、右クリックでアプリの編集・ミュート・削除。最初のスペースは 👋 Default |

データは `~/Library/Application Support/Orbit/`（`state.json`・`history.json`・`Extensions/`・`extensions-seen.json`・`extensions-granted.json`＝後から許可した権限・`auth.bin`＝ログイン・`sync.json`＝最後に同期した内容）。

### 入れ直したとき

Orbit.app を消して入れ直す（または dmg から手で上書きする）と、最初の起動で「前の Orbit のデータが残っています」と聞かれます。「そのまま使う」なら前のデータ（スペース・履歴・拡張機能・各アプリのログイン）を引き継ぎ、「消して始める」ならまっさらで始めて、前のデータは「Orbit 以前のデータ 日時」としてゴミ箱に入ります。アカウントにログインし直せば、同期していたものは戻ります。

仕組み：Mac はアプリが消されたことを知らせないので、アプリ本体（拡張属性 `dev.tcaret2jp.orbit.install`）とデータフォルダ（`install.json`）に同じ目印を置き、起動時に本体の目印がなければ「入れ直し」とみなして聞きます。対象は `/Applications` か `~/Applications` の `Orbit.app` だけで、dmg の上から直接開いたものや `dist/` のものでは何もしません。アップデート機能で入れ替えたときは目印を引き継ぐので、何も聞かれません。

## アカウントと同期の準備（初回だけ）

1. Supabase で新しいプロジェクトを作る（リージョンは Tokyo）
2. Google Cloud Console →「API とサービス」→「認証情報」で OAuth クライアント ID（ウェブアプリケーション）を作り、承認済みのリダイレクト URI に `https://<プロジェクトの ref>.supabase.co/auth/v1/callback` を入れる。OAuth 同意画面は「テスト」のままで、自分の Google アカウントをテストユーザーに足す
3. Supabase →「Authentication」→「Sign In / Providers」→ Google をオンにして、クライアント ID とシークレットを入れる
4. Supabase →「Authentication」→「URL Configuration」の Redirect URLs に `http://127.0.0.1:53682/callback/**`・`http://127.0.0.1:53683/callback/**`・`http://127.0.0.1:53684/callback/**` を足す（ログインのたびに末尾が変わるので `**` まで入れる）
5. Supabase の SQL Editor で [`supabase/migrations/0001_orbit.sql`](supabase/migrations/0001_orbit.sql) を実行する
6. `.env.example` を `.env` にコピーして、Project URL と anon（publishable）キーを入れる（`.env` はコミットしない）。ビルドした Orbit に埋め込まれる

## リリース（Mac で）

アプリのコードは private のまま、配布物だけ public の `tcaret2jp/orbit-releases` に置きます。

```bash
npm version patch --no-git-tag-version   # package.json の版を上げてコミット・push
npm run release:mac                       # ビルドして orbit-releases に下書きリリース
```

GitHub で下書きを公開すると、各 Orbit が次の確認で見つけて入れ替えます。dmg は新しく入れる人向け、zip と `latest-mac.yml` は自動アップデート用です。

### ほかの人の Mac に入れるとき

Orbit は Apple の Developer ID を持たない ad-hoc 署名です。ダウンロードした dmg から入れると、最初の起動だけ macOS に止められます。

1. dmg を開いて Orbit を「アプリケーション」へドラッグし、Orbit を開く
2. 「“Orbit”は開いていません／Apple は検証できませんでした」と出たら「完了」
3. システム設定 →「プライバシーとセキュリティ」の下の方にある「このまま開く」を押し、パスワードを入れる

「壊れているため開けません」と出る dmg は署名が壊れています（0.1.1 まで）。新しい版の dmg を使ってください。

## 開発

```bash
npm install
npm run dev        # 起動
npm run typecheck
npm test
npm run build && npm run test:ext  # 本物の Orbit で拡張機能を試す（画面が要る。-- --online でウェブストアからも入れる）
npm run build && npm run test:split # 本物の Orbit で Split View・並べ替え・フォルダを試す（画面が要る）
npm run build:mac  # Mac で dmg と zip を作る（ad-hoc 署名。最後に署名が正しいか確かめる）
```

開発用の環境変数：`ORBIT_USER_DATA=<dir>` でデータの場所を変える、`ORBIT_SELFTEST=split|peek|command|newtab|ext|settings|extensions|hidden|float|search|where|narrow|launch` で起動後にその画面を開く。
