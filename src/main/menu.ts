// The app menu. Its accelerators are the keyboard shortcuts, so they work even while a web page has focus.
import { Menu, app } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import type { Orbit } from './orbit'
import * as M from '../shared/model'

export function buildMenu(orbit: Orbit): void {
  const isMac = process.platform === 'darwin'
  const run = orbit.run.bind(orbit)
  const openCommand = () => run({ type: 'openOverlay', mode: { kind: 'command', editUrl: false } })
  const spaces: MenuItemConstructorOptions[] = Array.from({ length: 9 }, (_, i) => ({
    label: `スペース ${i + 1}`,
    accelerator: `CmdOrCtrl+${i + 1}`,
    click: () => {
      const id = M.spaceAt(orbit.state, i + 1)
      if (id) run({ type: 'selectSpace', spaceId: id })
    },
  }))

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const, label: 'Orbit について' },
              { type: 'separator' as const },
              { label: '設定…', accelerator: 'Cmd+,', click: () => run({ type: 'openSettings' }) },
              { type: 'separator' as const },
              { role: 'hide' as const, label: 'Orbit を隠す' },
              { role: 'hideOthers' as const, label: 'ほかを隠す' },
              { type: 'separator' as const },
              { role: 'quit' as const, label: 'Orbit を終了' },
            ],
          },
        ]
      : []),
    {
      label: 'ファイル',
      submenu: [
        {
          label: 'アプリを追加…',
          accelerator: 'CmdOrCtrl+N',
          click: () => run({ type: 'openOverlay', mode: { kind: 'addApp', spaceId: orbit.state.activeSpaceId, favorite: false } }),
        },
        { label: 'スペースを追加…', accelerator: 'CmdOrCtrl+G', click: () => run({ type: 'openOverlay', mode: { kind: 'addSpace' } }) },
        {
          label: 'タブを閉じる',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            const id = orbit.activeViewId()
            // Apps stay; only temporary tabs close, like pinned tabs in Arc. An app in a Split View leaves it.
            if (id) run({ type: 'closePane', view: id })
          },
        },
        ...(isMac ? [] : [{ type: 'separator' as const }, { label: '設定…', accelerator: 'Ctrl+,', click: () => run({ type: 'openSettings' }) }, { role: 'quit' as const, label: '終了' }]),
      ],
    },
    {
      label: '編集',
      submenu: [
        { role: 'undo', label: '取り消す' },
        { role: 'redo', label: 'やり直す' },
        { type: 'separator' },
        { role: 'cut', label: '切り取り' },
        { role: 'copy', label: 'コピー' },
        { role: 'paste', label: '貼り付け' },
        { role: 'selectAll', label: 'すべてを選択' },
      ],
    },
    {
      label: '表示',
      submenu: [
        // One command bar for everything (apps, tabs, history, URLs, search), on ⌘T and also Control+T on a Mac.
        { label: 'コマンドバー（アプリ・タブ・URL・検索）', accelerator: 'CmdOrCtrl+T', click: openCommand },
        ...(isMac ? [{ label: 'コマンドバー', accelerator: 'Ctrl+T', visible: false, acceleratorWorksWhenHidden: true, click: openCommand }] : []),
        { type: 'separator' },
        { label: 'サイドバーを表示／隠す', accelerator: 'CmdOrCtrl+S', click: () => run({ type: 'toggleSidebar' }) },
        { label: '横に画面を足す（Split View）', accelerator: 'CmdOrCtrl+Shift+=', click: () => run({ type: 'addPane' }) },
        { type: 'separator' },
        { label: '戻る', accelerator: 'CmdOrCtrl+[', click: () => run({ type: 'back' }) },
        { label: '進む', accelerator: 'CmdOrCtrl+]', click: () => run({ type: 'forward' }) },
        { label: '再読み込み', accelerator: 'CmdOrCtrl+R', click: () => run({ type: 'reload' }) },
        { type: 'separator' },
        { role: 'zoomIn', label: '拡大' },
        { role: 'zoomOut', label: '縮小' },
        { role: 'resetZoom', label: '実際のサイズ' },
        { role: 'togglefullscreen', label: 'フルスクリーン' },
        { type: 'separator' },
        { label: 'ページの開発者ツール', accelerator: 'CmdOrCtrl+Alt+I', click: () => orbit.currentWebContents()?.toggleDevTools() },
      ],
    },
    {
      label: 'スペース',
      submenu: [
        ...spaces,
        { type: 'separator' },
        { label: '次のスペース', accelerator: 'Ctrl+Tab', click: () => run({ type: 'shiftSpace', delta: 1 }) },
        { label: '前のスペース', accelerator: 'Ctrl+Shift+Tab', click: () => run({ type: 'shiftSpace', delta: -1 }) },
      ],
    },
    { role: 'windowMenu', label: 'ウインドウ' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
