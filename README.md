# Orbit

Web アプリをスペースごとに並べて使うデスクトップアプリ（Electron）。
Biscuit のように**アプリごとにログインが分かれ**、見た目と操作は **Arc ブラウザ**に寄せています。

- 対象：macOS（開発は Linux でも可）
- 見た目の基準：[`mock/arc-mockup.html`](mock/arc-mockup.html)

## できること

| 機能 | 操作 |
|---|---|
| スペース（Biscuit のグループ） | サイドバー下のアイコン、⌘1〜9、2本指で横スワイプ、⌘G で追加 |
| アプリ（ログインは別々） | ⌘N で追加。お気に入り（全スペース共通のタイル）か、スペースにピン留め。同じサービスを2つ足せば別アカウント |
| 一時タブ | 新しいタブで開くリンク（⌘クリック、target=_blank）だけが区切り線の下に増える。普通のリンクは同じタブのまま。開いたアプリのログインを引き継ぐ。⌘W で閉じる |
| コマンドバー | ⌘O でアプリ・タブ・履歴を探す、⌘L で今のタブの URL を変える（新規タブの ⌘T はない） |
| Split View | ⌘⇧= で直前のビューと左右に並べる |
| Peek | Shift+クリックでリンクを重ねて表示、Esc で閉じる、「タブにする」 |
| 通知・未読 | ページの通知を OS 通知に。未読はドットか数字、アプリ別ミュート・全体ミュート、Dock バッジ |
| Chrome 拡張機能 | ウェブストアの「Chrome に追加」か、設定（⌘,）で URL / ID を入力。ボタンは URL 欄の右 |
| その他 | ⌘S サイドバーを隠す、⌘[ ⌘] 戻る・進む、右クリックでアプリの編集・ミュート・削除 |

データは `~/Library/Application Support/Orbit/`（`state.json`・`history.json`・`Extensions/`）。

## 開発

```bash
npm install
npm run dev        # 起動
npm run typecheck
npm test
npm run build:mac  # Mac で dmg を作る（署名なし）
```

開発用の環境変数：`ORBIT_USER_DATA=<dir>` でデータの場所を変える、`ORBIT_SELFTEST=split|peek|command|newtab|ext|settings` で起動後にその画面を開く。
