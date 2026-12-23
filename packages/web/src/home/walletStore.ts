export const WALLET_STORE_URL =
  'https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn'

/**
 * Whether this is a phone or tablet, where the wallet can't be installed: it is an extension for
 * Chrome on a computer. An iPad calls itself a Mac with a touch screen; desktop Chrome, which only
 * a real Mac runs, always passes.
 */
export function isHandheld(device: { userAgent: string; maxTouchPoints?: number }): boolean {
  const { userAgent, maxTouchPoints = 0 } = device
  return (
    /Android|iPhone|iPad|iPod/.test(userAgent) ||
    (userAgent.includes('Macintosh') && maxTouchPoints > 1 && !userAgent.includes('Chrome/'))
  )
}
const HANDHELD = typeof navigator !== 'undefined' && isHandheld(navigator)

/** Fired on the window by an install link on a phone or tablet; ComputerNote.tsx answers it */
export const COMPUTER_NEEDED = 'noir:computer-needed'

export const walletLinkProps = {
  href: WALLET_STORE_URL,
  target: '_blank',
  rel: 'noopener noreferrer',
  onClick: (event: { preventDefault: () => void }) => {
    if (!HANDHELD) return
    event.preventDefault()
    window.dispatchEvent(new Event(COMPUTER_NEEDED))
  }
} as const

/** The main install button's label */
export const GET_WALLET = HANDHELD ? 'Get Noir on Your Computer' : 'Get Noir Wallet'

/** Where the live site is served; its Docs links go to the live docs. */
const LIVE_HOSTS = new Set(['www.zknoir.com', 'zknoir.com'])

/**
 * The docs that go with a copy of the site: the live site links to the live docs, and anything
 * else (the branch preview, local builds) to the docs preview of this branch. Both open on the
 * docs home page.
 */
export function docsUrlFor(hostname: string): string {
  return LIVE_HOSTS.has(hostname)
    ? 'https://docs.zknoir.com/'
    : 'https://feat-web-redesign.noir-wallet-docs.pages.dev/'
}

export const docsLinkProps = {
  href: docsUrlFor(typeof window === 'undefined' ? 'www.zknoir.com' : window.location.hostname),
  target: '_blank',
  rel: 'noopener noreferrer'
} as const
