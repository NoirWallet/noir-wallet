import type { MouseEvent } from 'react'

/**
 * For a link to another page of the site: a plain click opens it without loading the site again.
 * App.tsx listens for the event that Back and Forward send too, and shows the address's page.
 */
export function openPage(event: MouseEvent<HTMLAnchorElement>) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  const { href } = event.currentTarget
  if (href === window.location.href) return
  window.history.pushState(null, '', href)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
