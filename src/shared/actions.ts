// Things the command bar can do besides opening: the app and space actions, found by typing their name.
import type { Command } from './ipc'
import type { State } from './types'
import { activeSpace, appIdOfView } from './model'
import { groupOf, MAX_PANES } from './layout'

export interface Action {
  /** 'favorite', 'unfavorite', 'addApp', 'addSpace', 'editSpace', 'split', or 'space:<id>'. */
  id: string
  title: string
  /** The words it is found by (not the current app's name, so typing an app finds the app, not this). */
  keywords: string
  /** Emoji shown in place of a favicon. */
  glyph: string
}

/** The actions that make sense now. `currentViewId`: the view shown (an app, or a tab of one). */
export function actionsFor(state: State, currentViewId?: string): Action[] {
  const space = activeSpace(state)
  const appId = currentViewId && state.apps[currentViewId] ? currentViewId : undefined
  const out: Action[] = []
  if (appId) {
    const name = state.apps[appId].name
    out.push(
      state.favoriteIds.includes(appId)
        ? { id: 'unfavorite', title: `${name} をお気に入りから外す`, keywords: 'お気に入りから外す favorite unfavorite', glyph: '☆' }
        : { id: 'favorite', title: `${name} をお気に入りにする（全スペース共通）`, keywords: 'お気に入りにする favorite 追加', glyph: '⭐' },
    )
  }
  out.push(
    { id: 'addApp', title: 'アプリを追加', keywords: 'アプリを追加 add app new 新規', glyph: '➕' },
    { id: 'addSpace', title: 'スペースを追加', keywords: 'スペースを追加 add space new 新規', glyph: '🪐' },
    { id: 'editSpace', title: `スペース「${space.name}」を編集`, keywords: 'スペースを編集 edit space rename 名前 色 アイコン', glyph: space.icon || '✏️' },
  )
  if (currentViewId && appIdOfView(state, currentViewId) && (groupOf(space, currentViewId)?.panes.length ?? 1) < MAX_PANES) {
    out.push({ id: 'split', title: '横に画面を足す（Split View）', keywords: 'Split View split 分割 並べる 画面を足す', glyph: '◫' })
  }
  for (const sp of state.spaces) {
    if (sp.id === space.id) continue
    out.push({ id: `space:${sp.id}`, title: `スペース: ${sp.name}`, keywords: `スペース: ${sp.name} ${sp.name} space switch 移動 切り替え`, glyph: sp.icon || '•' })
  }
  return out
}

/** What an action does, as the commands Orbit already has. */
export function commandFor(state: State, id: string, currentViewId?: string): Command | undefined {
  const space = activeSpace(state)
  const appId = currentViewId && state.apps[currentViewId] ? currentViewId : undefined
  if (id === 'favorite' && appId) return { type: 'setFavorite', appId, favorite: true }
  if (id === 'unfavorite' && appId) return { type: 'setFavorite', appId, favorite: false }
  if (id === 'addApp') return { type: 'openOverlay', mode: { kind: 'addApp', spaceId: space.id, favorite: false } }
  if (id === 'addSpace') return { type: 'openOverlay', mode: { kind: 'addSpace' } }
  if (id === 'editSpace') return { type: 'openOverlay', mode: { kind: 'editSpace', spaceId: space.id } }
  if (id === 'split') return { type: 'addPane' }
  if (id.startsWith('space:')) {
    const spaceId = id.slice('space:'.length)
    if (state.spaces.some((s) => s.id === spaceId)) return { type: 'selectSpace', spaceId }
  }
  return undefined
}
