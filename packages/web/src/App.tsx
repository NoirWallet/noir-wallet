import { lazy, Suspense, useEffect } from 'react'
import { ZendeskControls } from './components/ZendeskControls'
import { FeedbackEntry } from './home/FeedbackEntry'
import { WalletPage } from './home/WalletPage'
import { currentAddress } from './moved'

const FrostVotePage = lazy(() => import('./pages/FrostVotePage'))
const V2BetaPage = lazy(() => import('./pages/V2BetaPage'))
const ShieldAndWinPage = lazy(() => import('./pages/ShieldAndWinPage'))
const FeedbackRewards = lazy(() => import('./home/FeedbackRewards'))
const Changelog = lazy(() => import('./home/Changelog'))
const PrivacyDashboard = lazy(() => import('./home/PrivacyDashboard'))
const PqReadiness = lazy(() => import('./home/PqReadiness'))

export default function App() {
  const { path, search, hash } = currentAddress(window.location)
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
      <ZendeskControls />
    </>
  )
}
