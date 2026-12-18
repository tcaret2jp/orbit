declare module '*.css'

declare namespace preact.JSX {
  interface IntrinsicElements {
    'browser-action-list': { key?: string; partition?: string; tab?: string; alignment?: string; class?: string }
  }
}
