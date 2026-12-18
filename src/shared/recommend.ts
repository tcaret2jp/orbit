// Apps people open many times a day, offered as satellites on the Orbit screen until you have enough of your own.
// Picking one adds it to the current space and opens it. Ordered by how often such apps tend to be opened.
import type { State } from './types'

export interface Recommended {
  id: string
  name: string
  url: string
  favicon: string
}

export const RECOMMENDED: Recommended[] = [
  { id: 'gmail', name: 'Gmail', url: 'https://mail.google.com/', favicon: 'https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico' },
  { id: 'gcal', name: 'Google カレンダー', url: 'https://calendar.google.com/', favicon: 'https://calendar.google.com/googlecalendar/images/favicons_2020q4/calendar_31.ico' },
  { id: 'slack', name: 'Slack', url: 'https://app.slack.com/client', favicon: 'https://app.slack.com/favicon.ico' },
  { id: 'notion', name: 'Notion', url: 'https://www.notion.so/', favicon: 'https://www.notion.so/images/favicon.ico' },
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/', favicon: 'https://chatgpt.com/cdn/assets/favicon-l4nq08hd.svg' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai/', favicon: 'https://claude.ai/favicon.ico' },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/', favicon: 'https://www.youtube.com/favicon.ico' },
  { id: 'x', name: 'X', url: 'https://x.com/', favicon: 'https://x.com/favicon.ico' },
  { id: 'gdrive', name: 'Google ドライブ', url: 'https://drive.google.com/', favicon: 'https://drive.google.com/favicon.ico' },
  { id: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/', favicon: 'https://www.instagram.com/favicon.ico' },
  { id: 'github', name: 'GitHub', url: 'https://github.com/', favicon: 'https://github.com/favicon.ico' },
  { id: 'discord', name: 'Discord', url: 'https://discord.com/app', favicon: 'https://discord.com/assets/favicon.ico' },
  { id: 'figma', name: 'Figma', url: 'https://www.figma.com/', favicon: 'https://www.figma.com/favicon.ico' },
  { id: 'spotify', name: 'Spotify', url: 'https://open.spotify.com/', favicon: 'https://open.spotify.com/favicon.ico' },
]

/** The site an address belongs to, without "www.", for telling whether you already have that app. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Recommendations for sites you do not have as an app yet, best first. */
export function recommendationsFor(state: State, limit: number): Recommended[] {
  if (limit <= 0) return []
  const have = new Set(Object.values(state.apps).map((a) => siteOf(a.url)))
  return RECOMMENDED.filter((r) => !have.has(siteOf(r.url))).slice(0, limit)
}
