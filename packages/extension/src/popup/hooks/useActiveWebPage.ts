import { useEffect, useState } from 'react'

export interface ActiveWebPage {
  readonly host: string
  readonly favicon: string
}

function readWebPage(tab: chrome.tabs.Tab | undefined): ActiveWebPage | null {
  return tab?.url && /^https?:/.test(tab.url)
    ? { host: new URL(tab.url).host, favicon: tab.favIconUrl ?? '' }
    : null
}

export function useActiveWebPage(): ActiveWebPage | null {
  const [page, setPage] = useState<ActiveWebPage | null>(null)
  useEffect(() => {
    let current = true
    const refresh = () =>
      void chrome.tabs
        .query({ active: true, currentWindow: true })
        .then(([tab]) => {
          if (!current) return
          const next = readWebPage(tab)
          setPage(known =>
            known?.host === next?.host && known?.favicon === next?.favicon ? known : next
          )
        })
        .catch(() => {})
    chrome.tabs.onActivated.addListener(refresh)
    chrome.tabs.onUpdated.addListener(refresh)
    refresh()
    return () => {
      current = false
      chrome.tabs.onActivated.removeListener(refresh)
      chrome.tabs.onUpdated.removeListener(refresh)
    }
  }, [])
  return page
}
