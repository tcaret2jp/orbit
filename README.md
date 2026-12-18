# Orbit

Web アプリをスペースごとに並べて使うデスクトップアプリ（Electron）。
アプリごとにログインが分かれ、見た目と操作は Arc ブラウザに寄せています。

- 対象：macOS（開発は Linux でも可）
- 見た目の基準：[`mock/arc-mockup.html`](mock/arc-mockup.html)

## 開発

```bash
npm install
npm run dev        # 起動
npm run typecheck
npm test
npm run build:mac  # Mac で dmg を作る
```
