import {
  lazy,
  startTransition,
  Suspense,
  useEffect,
  useLayoutEffect,
  useState,
  type ComponentType
} from 'react'
import { ZendeskControls } from './components/ZendeskControls'
import { ComputerNote } from './home/ComputerNote'
import { FeedbackEntry } from './home/FeedbackEntry'
import { WalletPage } from './home/WalletPage'
import { currentAddress } from './moved'
import { BN254, pageUrl, QUANTUM, seoPageFor } from './seo'

const FrostVotePage = lazy(() => import('./pages/FrostVotePage'))
const V2BetaPage = lazy(() => import('./pages/V2BetaPage'))
const ShieldAndWinPage = lazy(() => import('./activities/shield-and-win/ShieldAndWinPage'))
const ChristmasCampaignPage = lazy(() => import('./activities/christmas/ChristmasCampaignPage'))
const FeedbackRewards = lazy(() => import('./home/FeedbackRewards'))
const Changelog = lazy(() => import('./home/Changelog'))

/** The page this document was loaded for */
const FIRST_PATH = currentAddress(window.location).path

/**
 * A page that a tab opens in place. A new version of the site may have replaced its code since this
 * document was loaded; loading the address again then brings the new page.
 */
function tabPage(path: string, load: () => Promise<{ default: ComponentType }>) {
  return lazy(() =>
    load().catch(error => {
      if (path === FIRST_PATH) throw error
      window.location.reload()
      return new Promise<never>(() => {})
    })
  )
}
const loadMonitor = () => import('./home/PrivacyDashboard')
const loadTracker = () => import('./home/PqReadiness')
const PrivacyDashboard = tabPage(BN254.path, loadMonitor)
const PqReadiness = tabPage(QUANTUM.path, loadTracker)

export default function App() {
  const [{ path, search, hash, opened }, setAddress] = useState(() => ({
    ...currentAddress(window.location),
    /** By a link on another page (openPage), rather than loaded, or gone back to */
    opened: false
  }))
  // The page showing stays until the next one has loaded
  useEffect(() => {
    const follow = (event: PopStateEvent) =>
      startTransition(() =>
        setAddress(current => {
          const next = currentAddress(window.location)
          return next.path === current.path ? current : { ...next, opened: !event.isTrusted }
        })
      )
    window.addEventListener('popstate', follow)
    return () => window.removeEventListener('popstate', follow)
  }, [])
  useLayoutEffect(() => {
    if (!opened) return
    window.scrollTo({ top: 0, behavior: 'instant' })
    // The link that was clicked went away with its page: the new page's tab takes its place
    document
      .querySelector<HTMLElement>('main [aria-current="page"]')
      ?.focus({ preventScroll: true })
  }, [opened, path])
  const redirectUrl =
    path === '/github'
      ? __WALLET_REPOSITORY_URL__
      : path === '/beta' || path === '/beta/versions'
        ? __WALLET_RELEASES_URL__
        : null

  useEffect(() => {
    if (redirectUrl) {
      window.location.replace(redirectUrl)
    }
  }, [redirectUrl])

  // A page's own changes to its address come later and stay, so this looks at the path alone
  useEffect(() => {
    const { pathname } = window.location
    if (pathname !== path && pathname !== `${path}/`) {
      window.history.replaceState(window.history.state, '', `${path}${search}${hash}`)
    }
  }, [path, search, hash])

  // The code of the page behind the other tab, so that a click on it does not wait
  useEffect(() => {
    const load = path === QUANTUM.path ? loadMonitor : path === BN254.path ? loadTracker : undefined
    if (!load) return
    const timer = setTimeout(() => load().catch(() => {}), 1500)
    return () => clearTimeout(timer)
  }, [path])

  // Phones share a page by its canonical address, which the HTML gives for the page that was loaded
  useEffect(() => {
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', pageUrl(seoPageFor(path)))
  }, [path])

  if (redirectUrl) {
    return null
  }

  let page = <WalletPage path={path} />
  if (path === '/frost') {
    page = (
      <Suspense fallback={<div className="min-h-screen bg-bg" />}>
        <FrostVotePage />
      </Suspense>
    )
  } else if (path === '/v2/beta') {
    page = (
      <Suspense fallback={<div className="min-h-screen bg-bg" />}>
        <V2BetaPage />
      </Suspense>
    )
  } else if (path === '/campaign') {
    page = (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#000' }} />}>
        <ShieldAndWinPage />
      </Suspense>
    )
  } else if (path === '/campaign/christmas') {
    page = (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#000' }} />}>
        <ChristmasCampaignPage />
      </Suspense>
    )
  } else if (path === '/feedback') {
    page = (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#000' }} />}>
        <FeedbackRewards />
      </Suspense>
    )
  } else if (path === '/changelog') {
    page = (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#000' }} />}>
        <Changelog />
      </Suspense>
    )
  } else if (path === '/BN254Monitor') {
    page = (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#000' }} />}>
        <PrivacyDashboard />
      </Suspense>
    )
  } else if (path === '/PQAI') {
    page = (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#050808' }} />}>
        <PqReadiness />
      </Suspense>
    )
  }

  return (
    <>
      {page}
      {path !== '/feedback' && <FeedbackEntry />}
      <ComputerNote />
      <ZendeskControls />
    </>
  )
}
