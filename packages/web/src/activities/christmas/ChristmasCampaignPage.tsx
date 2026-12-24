import { useEffect, useRef, useState } from 'react'
import { Tooltip } from '../../components/Tooltip'
import { isHandheld, walletLinkProps } from '../../home/walletStore'
import { CHRISTMAS } from '../../seo'
import {
  detectNoirWallet,
  readAccounts,
  requestAccount,
  revokeAccount,
  subscribeAccounts,
  walletErrorMessage,
  type NoirEthereumProvider
} from '../shared/wallet'
import { confettiBurst } from '../shield-and-win/confetti'
import '../../tailwind.css'
import { loadChristmasCampaign, type ChristmasWalletUi, type ScratchSession } from './mock'
import { PrizePanel } from './PrizePanel'
import { RulesDialog } from './RulesDialog'
import { ScratchCardsSection } from './ScratchCardsSection'
import {
  hiddenSession,
  remainingCardIds,
  revealCards,
  sessionForAddress,
  unlockSession
} from './session'

const CARD_REFRESH_COOLDOWN_MS = 60_000
const CARD_REFRESH_SPIN_MS = 700
const PUBLIC_TOOLTIP_SRC = '/activities/shared/select-public-tooltip.png'
const CONNECT_HINT = 'Connect to see the codes from your past verified shields.'
const PHONE_HINT = 'Noir Wallet runs in desktop Chrome.'
const INSTALL_HINT = 'Installed it just now? Refresh this page.'

const NAV_CTRL =
  'inline-flex h-[38px] cursor-pointer items-center justify-center whitespace-nowrap rounded border border-[#ffffff33] bg-black px-4 font-[inherit] text-sm leading-[1.2] !text-white !no-underline'
const BTN =
  'inline-flex h-[52px] w-[210px] cursor-pointer items-center justify-center rounded-[6px] text-base font-medium leading-[1.2] !no-underline max-[759px]:w-full'
const BTN_PRIMARY = `${BTN} border-0 bg-[#00d18a] !text-black disabled:cursor-default disabled:opacity-70`
const BTN_GHOST = `${BTN} border border-[#424242] bg-[#ffffff0f] !text-white backdrop-blur-[5px]`

function detectPhone(): boolean {
  if (typeof window === 'undefined') return false
  return window.innerWidth < 760 || isHandheld(navigator)
}

function shortAddress(value: string): string {
  if (value.length <= 8) return value
  return `${value.slice(0, 4)}...${value.slice(-4)}`
}

function walletUi(input: {
  readonly phone: boolean
  readonly walletReady: boolean
  readonly provider: NoirEthereumProvider | null
  readonly accountReady: boolean
  readonly connectBusy: boolean
  readonly address: string | null
}): ChristmasWalletUi {
  if (input.phone) return { status: 'phone' }
  if (!input.walletReady || (input.provider !== null && !input.accountReady)) {
    return { status: 'detecting' }
  }
  if (input.provider === null) return { status: 'install' }
  if (input.connectBusy) return { status: 'connecting' }
  if (input.address) {
    return {
      status: 'connected',
      address: input.address,
      accountLabel: shortAddress(input.address)
    }
  }
  return { status: 'connect' }
}

export default function ChristmasCampaignPage() {
  const initialProvider = typeof window === 'undefined' ? null : detectNoirWallet()
  const [campaign, setCampaign] = useState(loadChristmasCampaign)
  const [provider, setProvider] = useState<NoirEthereumProvider | null>(initialProvider)
  const [walletReady, setWalletReady] = useState(initialProvider !== null)
  const [accountReady, setAccountReady] = useState(false)
  const [address, setAddress] = useState<string | null>(null)
  const [connectBusy, setConnectBusy] = useState(false)
  const [phone, setPhone] = useState(detectPhone)
  const [rulesOpen, setRulesOpen] = useState(() => window.location.hash === '#rules')
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [session, setSession] = useState<ScratchSession>(hiddenSession)
  const [refreshBusy, setRefreshBusy] = useState(false)
  const [refreshCooling, setRefreshCooling] = useState(false)
  const mountedRef = useRef(true)
  const addressRef = useRef(address)
  const sessionRef = useRef(session)
  const refreshGate = useRef({ busy: false, cooling: false })
  const refreshCooldownTimer = useRef(0)
  const refreshBusyTimer = useRef(0)
  const confettiCanvasRef = useRef<HTMLCanvasElement>(null)
  const confettiStopRef = useRef<(() => void) | null>(null)
  addressRef.current = address
  sessionRef.current = session

  const ui = walletUi({ phone, walletReady, provider, accountReady, connectBusy, address })
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  useEffect(() => {
    const previous = document.title
    document.title = CHRISTMAS.title
    return () => {
      document.title = previous
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      window.clearTimeout(refreshCooldownTimer.current)
      window.clearTimeout(refreshBusyTimer.current)
      confettiStopRef.current?.()
    }
  }, [])

  useEffect(() => {
    setSession(sessionForAddress(address))
    window.clearTimeout(refreshCooldownTimer.current)
    window.clearTimeout(refreshBusyTimer.current)
    refreshGate.current = { busy: false, cooling: false }
    setRefreshBusy(false)
    setRefreshCooling(false)
  }, [address])

  useEffect(() => {
    const onResize = () => setPhone(detectPhone())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const mark = () => {
      const next = detectNoirWallet()
      setProvider(current => (current === next ? current : next))
      if (next) setWalletReady(true)
    }
    mark()
    const timer = window.setTimeout(() => setWalletReady(true), 400)
    window.addEventListener('noirwallet#initialized', mark)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('noirwallet#initialized', mark)
    }
  }, [])

  useEffect(() => {
    if (!provider) {
      setAccountReady(true)
      return
    }
    let stopped = false
    setAccountReady(false)
    void readAccounts(provider).then(
      account => {
        if (stopped) return
        setAddress(account)
        setAccountReady(true)
      },
      error => {
        if (stopped) return
        setAccountReady(true)
        setNotice(walletErrorMessage(error))
      }
    )
    const unsubscribe = subscribeAccounts(provider, account => {
      if (stopped) return
      setAddress(account)
      setAccountReady(true)
    })
    return () => {
      stopped = true
      unsubscribe()
    }
  }, [provider])

  useEffect(() => {
    const onHash = () => setRulesOpen(window.location.hash === '#rules')
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (!rulesOpen && window.location.hash === '#rules') {
      const { pathname, search } = window.location
      window.history.replaceState(window.history.state, '', pathname + search)
    }
  }, [rulesOpen])

  function openRules() {
    setRulesOpen(true)
    if (window.location.hash !== '#rules') {
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${window.location.search}#rules`
      )
    }
  }

  function closeRules() {
    setRulesOpen(false)
  }

  async function onConnect() {
    const current = detectNoirWallet()
    if (!current || connectBusy) return
    setNotice(null)
    setConnectBusy(true)
    try {
      const next = await requestAccount(current)
      if (!mountedRef.current) return
      setAddress(next)
      setAccountReady(true)
    } catch (error) {
      if (!mountedRef.current) return
      setNotice(walletErrorMessage(error))
    } finally {
      if (mountedRef.current) setConnectBusy(false)
    }
  }

  async function onDisconnect() {
    const current = detectNoirWallet()
    if (!current || !addressRef.current) return
    try {
      await revokeAccount(current)
      if (!mountedRef.current) return
      setAddress(null)
    } catch (error) {
      if (!mountedRef.current) return
      setNotice(walletErrorMessage(error))
    }
  }

  function burstWinConfetti() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const canvas = confettiCanvasRef.current
    if (!canvas) return
    confettiStopRef.current?.()
    const box = canvas.getBoundingClientRect()
    confettiStopRef.current = confettiBurst(canvas, {
      x: box.width / 2,
      y: box.height * 0.35
    })
  }

  function revealIds(ids: readonly string[]) {
    const current = sessionRef.current
    if (current.phase !== 'unlocked' || ids.length === 0) return
    const already = new Set(current.revealedIds)
    const fresh = ids.filter(id => !already.has(id))
    if (fresh.length === 0) return
    const won = current.cards.some(card => fresh.includes(card.id) && card.prize.kind === 'win')
    setSession(revealCards(current, fresh))
    if (won) burstWinConfetti()
  }

  function onUnlock() {
    setSession(current => unlockSession(current))
  }

  function onRefreshCards() {
    const gate = refreshGate.current
    if (gate.busy || gate.cooling) return
    if (!addressRef.current) return
    gate.busy = true
    gate.cooling = true
    setRefreshBusy(true)
    setRefreshCooling(true)
    window.clearTimeout(refreshCooldownTimer.current)
    refreshCooldownTimer.current = window.setTimeout(() => {
      refreshGate.current.cooling = false
      if (mountedRef.current) setRefreshCooling(false)
    }, CARD_REFRESH_COOLDOWN_MS)
    setCampaign(loadChristmasCampaign())
    window.clearTimeout(refreshBusyTimer.current)
    refreshBusyTimer.current = window.setTimeout(() => {
      refreshGate.current.busy = false
      if (mountedRef.current) setRefreshBusy(false)
    }, CARD_REFRESH_SPIN_MS)
  }

  async function copyPageLink() {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setCopied(true)
    } catch {
      setNotice('Copy this page link into desktop Chrome.')
    }
  }

  async function sharePage() {
    if (!canShare) {
      await copyPageLink()
      return
    }
    try {
      await navigator.share({ title: document.title, url: window.location.href })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      await copyPageLink()
    }
  }

  let hint: string | null = null
  let hintWarn = false
  if (notice) {
    hint = notice
    hintWarn = true
  } else if (ui.status === 'phone') {
    hint = PHONE_HINT
  } else if (ui.status === 'install') {
    hint = INSTALL_HINT
  } else if (ui.status !== 'connected') {
    hint = CONNECT_HINT
  }

  return (
    <div className="min-h-screen min-h-dvh bg-black font-['DM_Sans',system-ui,sans-serif] text-white [font-variation-settings:'opsz'_14] [&_img]:block [&_img]:max-w-full">
      <header className="flex items-center justify-between gap-4 px-[65px] pt-[35px] max-[1100px]:px-6 max-[759px]:flex-wrap max-[759px]:pt-5">
        <a
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xl font-medium leading-[1.2] !text-white !no-underline"
          href="/"
        >
          <img
            className="size-10 rounded-full object-cover"
            src="/activities/shared/logo.jpg"
            alt=""
          />
          <span>Noir Wallet</span>
        </a>
        <div className="flex gap-[7px]">
          <a className={NAV_CTRL} href="/">
            Home
          </a>
          <button type="button" className={NAV_CTRL} onClick={openRules}>
            How it works
          </button>
          {ui.status === 'connected' ? (
            <button
              type="button"
              className="inline-flex size-[38px] cursor-pointer items-center justify-center rounded border border-[#ffffff33] bg-black text-[#ff5e59]"
              aria-label="Disconnect"
              onClick={() => void onDisconnect()}
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <path d="M16 17l5-5-5-5" />
                <path d="M21 12H9" />
              </svg>
            </button>
          ) : null}
        </div>
      </header>

      <main className="px-[65px] pt-[27px] pb-20 max-[1100px]:px-6">
        <section
          className="grid min-h-[538px] grid-cols-[minmax(0,1fr)_511px] items-start gap-12 rounded-[40px] bg-[#16161db3] p-[70px] max-[1100px]:grid-cols-1 max-[1100px]:px-6 max-[1100px]:py-9"
          aria-labelledby="xs-title"
        >
          <div>
            <p className="font-['Doto',ui-monospace,monospace] text-base font-bold leading-[1.2] tracking-normal text-[#ffc300] uppercase">
              {campaign.name}
            </p>
            <h1
              className="!mt-7 max-w-[540px] text-[60px] font-bold leading-none max-[1100px]:text-[clamp(36px,8vw,60px)]"
              id="xs-title"
            >
              Shield $44.
              <br />
              Scratch for <span className="text-[#ffbf00]">2 BNB</span>.
            </h1>
            <p className="!mt-6 max-w-[604px] text-base font-light leading-[1.5] text-[#d9d9d9]">
              Every $44 shielded in one transaction earns one scratch code. Each code wins a random
              prize — up to 2 BNB.
            </p>
            <ul className="!mt-[35px] flex !list-none flex-wrap gap-1.5 !p-0">
              <li className="inline-flex h-6 items-center rounded-[36px] bg-[#00d18a33] px-2.5 text-sm font-light leading-[1.5] text-[#00d18a]">
                $44 = 1 code
              </li>
              <li className="inline-flex h-6 items-center rounded-[36px] bg-[#00d18a33] px-2.5 text-sm font-light leading-[1.5] text-[#00d18a]">
                Win up to 2 BNB
              </li>
              <li className="inline-flex h-6 items-center rounded-[36px] bg-[#00d18a33] px-2.5 text-sm font-light leading-[1.5] text-[#00d18a]">
                No seed phrase ever asked
              </li>
            </ul>
            <div className="mt-[34px] flex flex-wrap gap-4 max-[759px]:flex-col">
              {ui.status === 'phone' ? (
                <button type="button" className={BTN_PRIMARY} onClick={() => void sharePage()}>
                  {canShare ? 'Send link to your computer' : copied ? 'Link copied' : 'Copy link'}
                </button>
              ) : null}
              {ui.status === 'install' ? (
                <a className={BTN_PRIMARY} {...walletLinkProps}>
                  Install Noir Wallet
                </a>
              ) : null}
              {ui.status === 'detecting' || ui.status === 'connecting' ? (
                <button type="button" className={BTN_PRIMARY} disabled aria-busy="true">
                  Connect Wallet
                </button>
              ) : null}
              {ui.status === 'connect' ? (
                <Tooltip
                  content={
                    <img src={PUBLIC_TOOLTIP_SRC} alt="Select the Public account in Noir Wallet" />
                  }
                  side="top"
                  variant="plain"
                >
                  <button type="button" className={BTN_PRIMARY} onClick={() => void onConnect()}>
                    Connect Wallet
                  </button>
                </Tooltip>
              ) : null}
              {ui.status === 'connected' ? (
                <button type="button" className={BTN_PRIMARY} disabled>
                  {ui.accountLabel}
                </button>
              ) : null}
              {ui.status !== 'phone' ? (
                <a className={BTN_GHOST} href="/">
                  Explore Noir Wallet
                </a>
              ) : null}
            </div>
            {hint ? (
              <p
                className={
                  hintWarn
                    ? '!mt-4 max-w-[504px] text-sm font-light leading-[1.5] text-[#ffc04d]'
                    : '!mt-4 max-w-[504px] text-sm font-light leading-[1.5] text-[#d9d9d9] opacity-60'
                }
                aria-live="polite"
              >
                {hint}
              </p>
            ) : null}
          </div>
          <PrizePanel campaign={campaign} onOpenRules={openRules} />
        </section>

        <div className="relative">
          <canvas
            ref={confettiCanvasRef}
            className="pointer-events-none absolute inset-0 z-[2] size-full"
            aria-hidden="true"
          />
          <ScratchCardsSection
            key={address ?? 'disconnected'}
            session={session}
            refreshBusy={refreshBusy}
            refreshCooling={refreshCooling}
            onReveal={id => revealIds([id])}
            onSubmitAll={() => revealIds(remainingCardIds(session))}
            onRefresh={onRefreshCards}
            onUnlock={onUnlock}
          />
        </div>
      </main>

      <RulesDialog open={rulesOpen} onClose={closeRules} />
    </div>
  )
}
