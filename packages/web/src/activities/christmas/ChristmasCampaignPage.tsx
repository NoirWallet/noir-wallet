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
import { confettiBurst } from './confetti'
import '../../tailwind.css'
import {
  ShieldScratchApiError,
  getCampaign,
  getCodes,
  getWinners,
  scratchAll,
  scratchCode,
  unlockCodes,
  type CodesSnapshot,
  type ScratchCode,
  type ScratchWinner
} from './api'
import { clearCachedCampaign, readCachedCampaign, writeCachedCampaign } from './campaign-cache'
import { clearCachedWinners, readCachedWinners, writeCachedWinners } from './winners-cache'
import { PrizePanel } from './PrizePanel'
import { RulesDialog } from './RulesDialog'
import { ScratchCardsSection } from './ScratchCardsSection'
import {
  hiddenSession,
  mergeScratchedCodes,
  sessionFromCodes,
  type ScratchSession
} from './session'
import {
  BONUS_REFRESH_HINT,
  CAMPAIGN_LOAD_ERROR,
  CAMPAIGN_MISSING,
  CAMPAIGN_POLL_INTERVAL_MS,
  CODES_POLL_INTERVAL_MS,
  PAYOUT_POLL_INTERVAL_MS,
  UNLOCK_AFTER_POST_DELAY_MS,
  UNLOCK_BONUS_POLL_INTERVAL_MS,
  UNLOCK_BONUS_POLL_LIMIT,
  WINNERS_POLL_INTERVAL_MS,
  campaignActionsOpen,
  codeIsWin,
  codeNeedsPayoutPoll,
  heroCopy,
  winnersSignature,
  type CampaignLoad
} from './view'

const CARD_REFRESH_COOLDOWN_MS = 60_000
const PUBLIC_TOOLTIP_SRC = '/activities/shared/select-public-tooltip.png'
const CONNECT_HINT =
  'Connect your wallet to see the scratch cards you’ve earned from eligible EVM shields made during the campaign.'
const PHONE_HINT = 'Noir Wallet runs in desktop Chrome.'
const INSTALL_HINT = 'Installed it just now? Refresh this page.'

const BTN =
  'inline-flex h-[52px] w-[210px] cursor-pointer items-center justify-center rounded-[6px] text-base font-medium leading-[1.2] !no-underline max-[759px]:w-full'
const BTN_PRIMARY = `${BTN} border-0 bg-[#00d18a] !text-black disabled:cursor-default disabled:opacity-70`
const BTN_GHOST = `${BTN} border border-[#424242] bg-[#ffffff0f] !text-white backdrop-blur-[5px]`

type ChristmasWalletUi =
  | { readonly status: 'phone' }
  | { readonly status: 'detecting' }
  | { readonly status: 'install' }
  | { readonly status: 'connect' }
  | { readonly status: 'connecting' }
  | { readonly status: 'connected'; readonly address: string; readonly accountLabel: string }

function detectPhone(): boolean {
  if (typeof window === 'undefined') return false
  return window.innerWidth < 760 || isHandheld(navigator)
}

function shortAddress(value: string): string {
  if (value.length <= 8) return value
  return `${value.slice(0, 4)}...${value.slice(-4)}`
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function errorMessage(error: unknown): string {
  if (error instanceof ShieldScratchApiError) return error.message
  if (error instanceof Error && error.message.length > 0) return error.message
  return 'Shield & Scratch could not complete this request.'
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

function readInitialLoad(): CampaignLoad {
  const campaign = readCachedCampaign()
  return campaign ? { phase: 'ready', campaign } : { phase: 'loading' }
}

function readInitialWinners(): readonly ScratchWinner[] {
  const campaign = readCachedCampaign()
  const cached = readCachedWinners(campaign?.id)
  return cached?.list ?? []
}

function snapshotNeedsPayoutPoll(snapshot: CodesSnapshot | null): boolean {
  return snapshot?.list.some(codeNeedsPayoutPoll) ?? false
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      window.clearTimeout(timer)
      reject(new DOMException('Cancelled', 'AbortError'))
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export default function ChristmasCampaignPage() {
  const initialProvider = typeof window === 'undefined' ? null : detectNoirWallet()
  const [load, setLoad] = useState<CampaignLoad>(readInitialLoad)
  const [winners, setWinners] = useState<readonly ScratchWinner[]>(readInitialWinners)
  const [now, setNow] = useState(() => Date.now())
  const [provider, setProvider] = useState<NoirEthereumProvider | null>(initialProvider)
  const [walletReady, setWalletReady] = useState(initialProvider !== null)
  const [accountReady, setAccountReady] = useState(false)
  const [address, setAddress] = useState<string | null>(null)
  const [connectBusy, setConnectBusy] = useState(false)
  const [phone, setPhone] = useState(detectPhone)
  const [rulesOpen, setRulesOpen] = useState(() => window.location.hash === '#rules')
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [snapshot, setSnapshot] = useState<CodesSnapshot | null>(null)
  const [session, setSession] = useState<ScratchSession>(hiddenSession)
  const [refreshBusy, setRefreshBusy] = useState(false)
  const [refreshCooling, setRefreshCooling] = useState(false)
  const [unlockBusy, setUnlockBusy] = useState(false)
  const [scratchBusy, setScratchBusy] = useState(false)
  const mountedRef = useRef(true)
  const addressRef = useRef(address)
  const loadRef = useRef(load)
  const winnersRef = useRef(winners)
  const snapshotRef = useRef(snapshot)
  const scratchBusyRef = useRef(scratchBusy)
  const refreshGate = useRef({ busy: false, cooling: false })
  const refreshCooldownTimer = useRef(0)
  const codesAbort = useRef<AbortController | null>(null)
  const actionAbort = useRef<AbortController | null>(null)
  const confettiCanvasRef = useRef<HTMLCanvasElement>(null)
  const confettiStopRef = useRef<(() => void) | null>(null)
  const scratchAreaRef = useRef<HTMLDivElement>(null)
  addressRef.current = address
  loadRef.current = load
  winnersRef.current = winners
  snapshotRef.current = snapshot
  scratchBusyRef.current = scratchBusy

  const ui = walletUi({ phone, walletReady, provider, accountReady, connectBusy, address })
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
  const campaign = load.phase === 'ready' ? load.campaign : null
  const hero = heroCopy(campaign)
  const actionsOpen = campaignActionsOpen(load)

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
      codesAbort.current?.abort()
      actionAbort.current?.abort()
      confettiStopRef.current?.()
    }
  }, [])

  useEffect(() => {
    let stopped = false
    let controller = new AbortController()
    const refresh = async () => {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      try {
        const next = await getCampaign(signal)
        if (stopped) return
        if (next) {
          writeCachedCampaign(next)
          setLoad({ phase: 'ready', campaign: next })
          const cachedWinners = readCachedWinners()
          if (cachedWinners && cachedWinners.campaignId !== next.id) {
            clearCachedWinners()
          }
        } else {
          clearCachedCampaign()
          clearCachedWinners()
          setWinners([])
          setLoad({ phase: 'missing' })
        }
      } catch (error) {
        if (stopped || isAbortError(error)) return
        if (loadRef.current.phase === 'ready') return
        setLoad({ phase: 'error' })
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), CAMPAIGN_POLL_INTERVAL_MS)
    return () => {
      stopped = true
      controller.abort()
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (load.phase === 'missing') return
    let stopped = false
    let controller = new AbortController()
    const refresh = async () => {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      try {
        const next = await getWinners(signal)
        if (stopped) return
        if (next.list.length === 0) {
          clearCachedWinners()
          if (winnersRef.current.length > 0) setWinners([])
          return
        }
        if (loadRef.current.phase === 'ready') {
          const campaignId = loadRef.current.campaign.id
          const cached = readCachedWinners(campaignId)
          if (!cached || winnersSignature(cached.list) !== winnersSignature(next.list)) {
            writeCachedWinners(campaignId, next.list)
          }
        }
        if (winnersSignature(winnersRef.current) !== winnersSignature(next.list)) {
          setWinners(next.list)
        }
      } catch (error) {
        if (stopped || isAbortError(error)) return
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), WINNERS_POLL_INTERVAL_MS)
    return () => {
      stopped = true
      controller.abort()
      window.clearInterval(timer)
    }
  }, [load.phase === 'ready' ? load.campaign.id : load.phase])

  useEffect(() => {
    if (campaign?.status !== 'ACTIVE' && campaign?.status !== 'UPCOMING') return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [campaign?.status])

  useEffect(() => {
    setSnapshot(null)
    setSession(hiddenSession())
    window.clearTimeout(refreshCooldownTimer.current)
    refreshGate.current = { busy: false, cooling: false }
    setRefreshBusy(false)
    setRefreshCooling(false)
    setUnlockBusy(false)
    setScratchBusy(false)
    if (!address) return
    const controller = new AbortController()
    codesAbort.current = controller
    void loadCodes(address, controller.signal, true)
    return () => {
      controller.abort()
      actionAbort.current?.abort()
    }
  }, [address])

  useEffect(() => {
    if (!address) return
    const interval = snapshotNeedsPayoutPoll(snapshot)
      ? PAYOUT_POLL_INTERVAL_MS
      : CODES_POLL_INTERVAL_MS
    const timer = window.setInterval(() => {
      const current = addressRef.current
      if (!current || scratchBusyRef.current) return
      void loadCodes(current, undefined, false)
    }, interval)
    return () => window.clearInterval(timer)
  }, [address, snapshot])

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

  function applySnapshot(nextAddress: string, next: CodesSnapshot) {
    snapshotRef.current = next
    setSnapshot(next)
    setSession(sessionFromCodes(nextAddress, next))
  }

  async function loadCodes(nextAddress: string, signal: AbortSignal | undefined, report: boolean) {
    try {
      const next = await getCodes(nextAddress, signal)
      if (!mountedRef.current || addressRef.current !== nextAddress) return
      applySnapshot(nextAddress, next)
    } catch (error) {
      if (!mountedRef.current || isAbortError(error)) return
      if (report) setNotice(errorMessage(error))
    }
  }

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
    const area = scratchAreaRef.current?.getBoundingClientRect()
    confettiStopRef.current = confettiBurst(
      canvas,
      area
        ? {
            x: area.left + area.width / 2,
            y: area.top + Math.min(area.height * 0.28, 140)
          }
        : { x: window.innerWidth / 2, y: window.innerHeight * 0.62 }
    )
  }

  function revealScratched(previous: CodesSnapshot | null, scratched: readonly ScratchCode[]) {
    const freshWins = scratched.filter(code => {
      if (!codeIsWin(code)) return false
      const before = previous?.list.find(item => item.code === code.code)
      return before?.status !== 'SCRATCHED'
    })
    if (freshWins.length > 0) burstWinConfetti()
  }

  async function onUnlock() {
    const current = addressRef.current
    if (!current || unlockBusy || !actionsOpen) return
    setNotice(null)
    setUnlockBusy(true)
    actionAbort.current?.abort()
    const controller = new AbortController()
    actionAbort.current = controller
    try {
      await wait(UNLOCK_AFTER_POST_DELAY_MS, controller.signal)
      await unlockCodes(current, controller.signal)
      let next = await getCodes(current, controller.signal)
      if (!mountedRef.current || addressRef.current !== current) return
      applySnapshot(current, next)
      let sawBonus = next.list.some(code => code.source === 'BONUS')
      for (let attempt = 0; !sawBonus && attempt < UNLOCK_BONUS_POLL_LIMIT; attempt += 1) {
        await wait(UNLOCK_BONUS_POLL_INTERVAL_MS, controller.signal)
        next = await getCodes(current, controller.signal)
        if (!mountedRef.current || addressRef.current !== current) return
        applySnapshot(current, next)
        sawBonus = next.list.some(code => code.source === 'BONUS')
      }
      if (!sawBonus) setNotice(BONUS_REFRESH_HINT)
    } catch (error) {
      if (!mountedRef.current || isAbortError(error)) return
      setNotice(errorMessage(error))
    } finally {
      if (mountedRef.current) setUnlockBusy(false)
    }
  }

  async function onScratch(code: string): Promise<boolean> {
    const current = addressRef.current
    if (!current || scratchBusy || !actionsOpen) return false
    setNotice(null)
    setScratchBusy(true)
    try {
      const result = await scratchCode(current, code)
      if (!mountedRef.current || addressRef.current !== current) {
        if (mountedRef.current) setScratchBusy(false)
        return false
      }
      const previous = snapshotRef.current
      const merged = previous
        ? mergeScratchedCodes(previous, result.list)
        : { unlocked: true, total: result.list.length, list: result.list }
      applySnapshot(current, merged)
      return true
    } catch (error) {
      if (mountedRef.current) setScratchBusy(false)
      if (!mountedRef.current || isAbortError(error)) return false
      setNotice(errorMessage(error))
      return false
    }
  }

  function onCardFullyRevealed(code: string) {
    const scratched = snapshotRef.current?.list.find(item => item.code === code)
    if (scratched && codeIsWin(scratched)) burstWinConfetti()
    if (mountedRef.current) setScratchBusy(false)
    const current = addressRef.current
    if (current) void loadCodes(current, undefined, false)
  }

  async function onSubmitAll() {
    const current = addressRef.current
    if (!current || scratchBusy || !actionsOpen) return
    setNotice(null)
    setScratchBusy(true)
    try {
      const previous = snapshotRef.current
      const result = await scratchAll(current)
      if (!mountedRef.current || addressRef.current !== current) return
      const next = await getCodes(current)
      if (!mountedRef.current || addressRef.current !== current) return
      applySnapshot(current, next)
      revealScratched(previous, result.list)
    } catch (error) {
      if (!mountedRef.current || isAbortError(error)) return
      setNotice(errorMessage(error))
    } finally {
      if (mountedRef.current) setScratchBusy(false)
    }
  }

  function onRefreshCards() {
    const gate = refreshGate.current
    if (gate.busy || gate.cooling) return
    const current = addressRef.current
    if (!current) return
    gate.busy = true
    gate.cooling = true
    setRefreshBusy(true)
    setRefreshCooling(true)
    window.clearTimeout(refreshCooldownTimer.current)
    refreshCooldownTimer.current = window.setTimeout(() => {
      refreshGate.current.cooling = false
      if (mountedRef.current) setRefreshCooling(false)
    }, CARD_REFRESH_COOLDOWN_MS)
    void loadCodes(current, undefined, true).finally(() => {
      refreshGate.current.busy = false
      if (mountedRef.current) setRefreshBusy(false)
    })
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
          <a
            className="inline-flex h-[38px] cursor-pointer items-center justify-center whitespace-nowrap rounded border border-[#ffffff33] bg-black px-4 font-[inherit] text-sm leading-[1.2] !text-white !no-underline"
            href="/"
          >
            Home
          </a>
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
          className="grid mx-auto max-w-[1310px] min-h-[538px] grid-cols-[minmax(0,1fr)_511px] items-start gap-12 rounded-[40px] bg-[#16161db3] p-[70px] max-[1100px]:grid-cols-1 max-[1100px]:px-6 max-[1100px]:py-9"
          aria-labelledby="xs-title"
        >
          <div>
            <p className="font-['Doto',ui-monospace,monospace] text-base font-bold leading-[1.2] tracking-normal text-[#ffc300] uppercase">
              {hero.name}
            </p>
            <h1
              className="!mt-7 max-w-[540px] text-[60px] font-bold leading-none max-[1100px]:text-[clamp(36px,8vw,60px)]"
              id="xs-title"
            >
              Shield ${hero.unitUsd}.
              <br />
              Win up to <span className="text-[#ffbf00]">{hero.grandBnb} BNB</span>.
            </h1>
            <p className="!mt-6 max-w-[640px] text-base font-light leading-[1.5] text-[#d9d9d9]">
              {load.phase === 'error'
                ? CAMPAIGN_LOAD_ERROR
                : load.phase === 'missing'
                  ? CAMPAIGN_MISSING
                  : `Shield your EVM assets through Noir Wallet. Every $${hero.unitUsd} shielded in a single transaction earns you one scratch card for a chance to win up to ${hero.grandBnb} BNB. Your funds remain in your own wallet.`}
            </p>
            <ul className="!mt-[35px] flex !list-none flex-wrap gap-1.5 !p-0">
              <li className="inline-flex h-6 items-center rounded-[36px] bg-[#00d18a33] px-2.5 text-sm font-light leading-[1.5] text-[#00d18a]">
                EVM Assets Only
              </li>
              <li className="inline-flex h-6 items-center rounded-[36px] bg-[#00d18a33] px-2.5 text-sm font-light leading-[1.5] text-[#00d18a]">
                ${hero.unitUsd} = 1 Scratch Card
              </li>
              <li className="inline-flex h-6 items-center rounded-[36px] bg-[#00d18a33] px-2.5 text-sm font-light leading-[1.5] text-[#00d18a]">
                No Seed Phrase Required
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
          <PrizePanel load={load} now={now} winners={winners} onOpenRules={openRules} />
        </section>

        <div ref={scratchAreaRef}>
          <ScratchCardsSection
            key={address ?? 'disconnected'}
            session={session}
            campaign={campaign}
            connected={address !== null}
            actionsOpen={actionsOpen}
            unlockBusy={unlockBusy}
            scratchBusy={scratchBusy}
            refreshBusy={refreshBusy}
            refreshCooling={refreshCooling}
            onReveal={onScratch}
            onFullyRevealed={onCardFullyRevealed}
            onSubmitAll={() => void onSubmitAll()}
            onRefresh={onRefreshCards}
            onUnlock={() => void onUnlock()}
          />
        </div>
      </main>

      <canvas
        ref={confettiCanvasRef}
        className="pointer-events-none fixed inset-0 z-40 h-dvh w-screen"
        aria-hidden="true"
      />
      <RulesDialog open={rulesOpen} campaign={campaign} onClose={closeRules} />
    </div>
  )
}
