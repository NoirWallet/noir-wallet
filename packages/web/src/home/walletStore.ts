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

/** The browser's client hints, which only Chromium browsers have (missing from TypeScript's types) */
type ClientHints = { userAgentData?: { brands: readonly { brand: string }[] } }

/**
 * Whether this is Google Chrome, which the wallet is made for. Edge, Brave and Opera give their own
 * names here, and Chromium builds such as Ungoogled Chromium give none; Firefox and Safari have no
 * client hints at all.
 */
function isChrome({ userAgentData }: ClientHints): boolean {
  return userAgentData?.brands.some(({ brand }) => brand === 'Google Chrome') ?? false
}

function installNeeds(): 'computer' | 'chrome' | null {
  if (typeof navigator === 'undefined') return null
  if (HANDHELD) return 'computer'
  return isChrome(navigator as ClientHints) ? null : 'chrome'
}
/** What this visitor still needs before the wallet can be installed; null when nothing is missing */
export const INSTALL_NEEDS = installNeeds()

/** Fired on the window by an install link while INSTALL_NEEDS is set; ComputerNote.tsx answers it */
export const SHOW_INSTALL_NOTE = 'noir:install-note'

export const walletLinkProps = {
  href: WALLET_STORE_URL,
  target: '_blank',
  rel: 'noopener noreferrer',
  onClick: (event: { preventDefault: () => void }) => {
    if (!INSTALL_NEEDS) return
    event.preventDefault()
    window.dispatchEvent(new Event(SHOW_INSTALL_NOTE))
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
