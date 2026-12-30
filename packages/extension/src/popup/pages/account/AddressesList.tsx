import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { useNavigate } from '../../provider/Router'
import { PageHeader } from '../../components/common/PageHeader'
import { InlineError } from '../../components/common/InlineError'
import { TransactionNotice } from '../../components/transaction/TransactionNotice'
import { ReceivingAddressLayout } from '../../components/account/ReceivingAddressLayout'
import { CopyFeedbackIcon, CopyToast, useCopyToClipboard } from '../../components/common/CopyToast'
import { PrivateAddressWarningDialog } from '../../components/account/PrivateAddressWarningDialog'
import {
  accountNetworkAddressLabel,
  accountNetworkIconChain,
  accountNetworkLabel,
  addIncognitoNetworkPath,
  incognitoPresentation,
  publicZcashSchemes,
  publicZcashSource,
  receivingAddresses,
  zcashAddressSource,
  zcashSettingsPath
} from '@/popup/services/account-network-presentation'
import { ChainIcon } from '../../components/common/ChainIcon'
import {
  LegacyAddressToggle,
  useZcashFundingLabels,
  ZcashFundingBadge
} from '../../components/zcash/ZcashFundingBadge'
import evmGroupIcon from '@/images/figma-evm-group.svg'
import { Button } from '../../components/ui/button'
import { ListSkeleton, Skeleton } from '../../components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog'
import { SearchInput } from '../../components/ui/input'
import { Tooltip } from '../../components/ui/tooltip'
import {
  accountNetworksClient,
  getIncognito,
  type AccountNetworkAddressView,
  type AccountNetworksView,
  type AccountNetworkView
} from '../../services/account-networks-client'
import { cn } from '@/lib/utils'
import { formatSortAddress, getAccountDisplayName } from '@/lib/format'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import { useBonsaiAddress, usePortfolioSnapshot } from '@/popup/hooks/usePortfolioSnapshot'
import { AccountAvatar } from '../../components/account/AccountAvatar'
import { manageableSoftwareAccountFamilies } from '@/popup/services/account-network-selection-client'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { useDAppExecutionMode } from '@/popup/hooks/useDAppExecutionMode'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { useIncognitoSetupResume } from '@/popup/hooks/useIncognitoSetupResume'
import { IncognitoSetupButton } from '@/popup/components/account/IncognitoSetupButton'
import { getZcashChainId } from '@/core/chains/registry'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'

function missingFamilyRowLabel(family: string) {
  if (family === 'evm') return 'Ethereum & EVM'
  if (family === 'zcash') return 'Zcash'
  return family.toUpperCase()
}

interface AddressQrTarget {
  readonly network: AccountNetworkView
  readonly address: AccountNetworkAddressView
  readonly displayName?: string
  readonly confidential?: boolean
}

function PrivateAddressRisk() {
  const { t } = useTranslation()
  return (
    <Tooltip content={t('portfolio.incognitoAddressWarning')} side="bottom">
      <button
        type="button"
        aria-label={t('portfolio.incognitoAddressRisk')}
        className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
      >
        <Icon icon="lucide:info" width={15} height={15} />
      </button>
    </Tooltip>
  )
}

function AddressValue({
  value,
  className
}: {
  readonly value: string
  readonly className?: string
}) {
  return (
    <span className={cn('block min-w-0 truncate', className)} title={value} aria-label={value}>
      {formatSortAddress(value)}
    </span>
  )
}

function AddressActionButtons({
  copyLabel,
  copyTitle = copyLabel,
  qrLabel,
  qrTitle = 'Show QR code',
  copied = false,
  onCopy,
  onShowQr
}: {
  readonly copyLabel: string
  readonly copyTitle?: string
  readonly qrLabel: string
  readonly qrTitle?: string
  readonly copied?: boolean
  readonly onCopy: () => void
  readonly onShowQr: () => void
}) {
  const buttonClass =
    'wallet-interactive flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-white/10 hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2'
  return (
    <div className="ml-auto flex shrink-0 items-center">
      <button
        type="button"
        aria-label={copyLabel}
        title={copyTitle}
        className={buttonClass}
        onClick={onCopy}
      >
        <CopyFeedbackIcon copied={copied} width={17} />
      </button>
      <button
        type="button"
        aria-label={qrLabel}
        title={qrTitle}
        className={buttonClass}
        onClick={onShowQr}
      >
        <Icon icon="lucide:qr-code" width={17} height={17} />
      </button>
    </div>
  )
}

function AddressActions({
  network,
  address,
  displayName,
  onCopy,
  isCopied,
  onShowQr
}: {
  readonly network: AccountNetworkView
  readonly address: AccountNetworkAddressView
  readonly displayName?: string
  readonly onCopy: (address: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly onShowQr: (target: AddressQrTarget) => void
}) {
  const labels = useZcashFundingLabels()
  const { t } = useTranslation()
  const type =
    network.chain.family === 'evm'
      ? t('portfolio.addressModePublic')
      : accountNetworkAddressLabel(network, address, labels)
  const networkName = displayName ?? network.chain.displayName
  const copyLabel = t('portfolio.copyTypedAddress', { network: networkName, type })
  const copyKey = `${network.chain.id}-${address.scheme}`
  return (
    <AddressActionButtons
      copyLabel={copyLabel}
      qrLabel={t('portfolio.showTypedAddressQr', { network: networkName, type })}
      qrTitle={t('portfolio.showQr')}
      copied={isCopied(copyKey)}
      onCopy={() => onCopy(address.value, copyKey)}
      onShowQr={() => onShowQr({ network, address, displayName })}
    />
  )
}

function AddressRow({
  network,
  address,
  displayName,
  legacyDisclosure,
  onCopy,
  isCopied,
  onShowQr
}: {
  readonly network: AccountNetworkView
  readonly address: AccountNetworkAddressView
  readonly displayName?: string
  readonly legacyDisclosure?: ReactNode
  readonly onCopy: (address: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly onShowQr: (target: AddressQrTarget) => void
}) {
  const { t } = useTranslation()
  const zcashType = zcashAddressSource(address)
  const bitcoinType =
    network.chain.family === 'bitcoin' ? accountNetworkAddressLabel(network, address) : null

  return (
    <div className={cn('flex min-w-0 items-center gap-2', zcashType ? 'min-h-9' : 'min-h-10')}>
      {network.chain.family === 'evm' && (
        <span className="shrink-0 rounded bg-white/7 px-1.5 py-0.5 text-[10px] font-medium text-muted">
          {t('portfolio.public')}
        </span>
      )}
      {bitcoinType && (
        <span className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 text-[10px] text-muted">
          {bitcoinType}
        </span>
      )}
      <AddressValue
        value={address.value}
        className={cn('text-xs leading-4 text-muted', !zcashType && 'flex-1')}
      />
      {zcashType && <ZcashFundingBadge source={zcashType} />}
      {legacyDisclosure}
      <AddressActions
        network={network}
        address={address}
        displayName={displayName}
        onCopy={onCopy}
        isCopied={isCopied}
        onShowQr={onShowQr}
      />
    </div>
  )
}

function AddressNetworkGroup({
  network,
  bonsai,
  preferredReceiveScheme,
  mode,
  onCopy,
  isCopied,
  onCopyPrivateExecution,
  onShowQr,
  onOpenSettings
}: {
  readonly network: AccountNetworkView
  readonly mode: 'public' | 'private'
  readonly bonsai?: string
  readonly preferredReceiveScheme?: AccountNetworkAddressView['scheme']
  readonly onCopy: (address: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly onCopyPrivateExecution: (address: string) => void
  readonly onShowQr: (target: AddressQrTarget) => void
  readonly onOpenSettings?: () => void
}) {
  const { t } = useTranslation()
  const [legacyExpanded, setLegacyExpanded] = useState(false)
  const { addresses, preferredAddress, legacyToggleAddress } = receivingAddresses(
    network,
    bonsai,
    legacyExpanded,
    preferredReceiveScheme
  )
  const privateExecutionAddress = mode === 'private' ? network.privateExecutionAddress : undefined
  const displayName = accountNetworkLabel(network)
  const singleAddress = addresses.length === 1 ? addresses[0] : null
  const singleBitcoinType =
    singleAddress && network.chain.family === 'bitcoin'
      ? accountNetworkAddressLabel(network, singleAddress)
      : null

  const icon = (
    <ChainIcon
      chain={accountNetworkIconChain(network)}
      width={32}
      height={32}
      className="shrink-0 rounded-lg"
    />
  )

  if (mode === 'private' && network.chain.family !== 'zcash') {
    if (!privateExecutionAddress || !addresses.length) return null
    return (
      <section
        className="flex min-h-[72px] min-w-0 items-center gap-[13px] border-b border-border/40 py-2"
        aria-label={t('portfolio.typedAddress', { network: displayName, type: 'Incognito' })}
      >
        {icon}
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1.5 text-base font-medium leading-[21px] text-foreground">
            <span className="truncate">{displayName}</span>
            <span className="shrink-0 rounded bg-private/15 px-1.5 py-0.5 text-xs text-private">
              Incognito
            </span>
            <PrivateAddressRisk />
          </h2>
          <AddressValue
            value={privateExecutionAddress}
            className="mt-0.5 block text-xs leading-4 text-muted"
          />
        </div>
        <AddressActionButtons
          copyLabel={t('portfolio.copyTypedAddress', { network: displayName, type: 'Incognito' })}
          copyTitle={t('portfolio.copyAddress')}
          qrLabel={t('portfolio.showTypedAddressQr', { network: displayName, type: 'Incognito' })}
          qrTitle={t('portfolio.showQr')}
          onCopy={() => onCopyPrivateExecution(privateExecutionAddress)}
          onShowQr={() =>
            onShowQr({
              network,
              displayName,
              confidential: true,
              address: {
                value: privateExecutionAddress,
                scheme: addresses[0].scheme,
                privacy: 'transparent',
                preferredForReceive: false
              }
            })
          }
        />
      </section>
    )
  }

  if (singleAddress && network.chain.family !== 'zcash') {
    return (
      <section className="min-w-0 py-3" aria-label={displayName}>
        <div className="flex min-w-0 items-center gap-[13px]">
          {icon}
          <div className="min-w-0 flex-1">
            <h2 className="flex min-w-0 items-center gap-1.5 text-base font-medium leading-[21px] text-foreground">
              <span className="truncate">{displayName}</span>
            </h2>
            <div className="mt-0.5 flex min-w-0 items-center gap-2">
              {singleBitcoinType && (
                <span className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 text-[10px] text-muted">
                  {singleBitcoinType}
                </span>
              )}
              <AddressValue value={singleAddress.value} className="text-xs leading-4 text-muted" />
            </div>
          </div>
          <AddressActions
            network={network}
            address={singleAddress}
            displayName={displayName}
            onCopy={onCopy}
            isCopied={isCopied}
            onShowQr={onShowQr}
          />
        </div>
      </section>
    )
  }

  return (
    <section className="min-w-0 py-3" aria-label={displayName}>
      <div className="relative flex min-w-0 items-center gap-[13px]">
        {network.chain.family === 'zcash' ? (
          <div className="absolute top-0 left-0">{icon}</div>
        ) : (
          icon
        )}
        <div className={cn('min-w-0 flex-1', network.chain.family === 'zcash' && 'pl-[45px]')}>
          <h2 className="truncate text-base font-medium leading-[21px] text-foreground">
            {displayName}
          </h2>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            aria-label={t('portfolio.openZcashSettings')}
            title={t('portfolio.zcashSettings')}
            className="wallet-interactive ml-auto flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/5 hover:text-foreground active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
            onClick={onOpenSettings}
          >
            <Icon icon="lucide:settings-2" width={16} height={16} />
          </button>
        )}
      </div>
      <div className={network.chain.family === 'zcash' ? 'pl-[45px]' : 'mt-2 space-y-0.5'}>
        {preferredReceiveScheme && !preferredAddress && (
          <p role="status" className="py-2 text-xs text-muted">
            {t('portfolio.selectedReceivingAddressUnavailable')}
          </p>
        )}
        {addresses.map(address => (
          <AddressRow
            key={`${address.scheme}:${address.value}`}
            network={network}
            address={address}
            displayName={displayName}
            legacyDisclosure={
              address.value === legacyToggleAddress && (
                <LegacyAddressToggle
                  expanded={legacyExpanded}
                  onToggle={() => setLegacyExpanded(expanded => !expanded)}
                />
              )
            }
            onCopy={onCopy}
            isCopied={isCopied}
            onShowQr={onShowQr}
          />
        ))}
      </div>
    </section>
  )
}

export function AddressesList({
  receive = false,
  receiveAccount
}: {
  readonly receive?: boolean
  readonly receiveAccount?: ActiveAccountIdentity
}) {
  const { t } = useTranslation()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const activeWalletId = useWalletStore(state => state.currentWalletId)
  const activeAccountId = useWalletStore(state => state.currentAccountId)
  const network = useWalletStore(state => state.currentNetwork)
  const fundingSource =
    receive && searchParams.get('chainId') === getZcashChainId(network)
      ? publicZcashSource(searchParams.get('fundingSource'))
      : null
  const preferredReceiveScheme = fundingSource ? publicZcashSchemes[fundingSource] : undefined
  const walletId =
    searchParams.get('walletId') ?? (receive ? (receiveAccount?.walletId ?? activeWalletId) : null)
  const accountId =
    searchParams.get('accountId') ??
    (receive ? (receiveAccount?.accountId ?? activeAccountId) : null)
  const requestedIncognito =
    searchParams.get('mode') === 'incognito' || searchParams.get('mode') === 'private'

  if (!walletId || !accountId) {
    return (
      <div className="page-container">
        <PageHeader title={t('portfolio.address')} showBack />
        <div className="flex flex-1 items-center justify-center px-5">
          <p className="text-center text-muted">{t('portfolio.noAccount')}</p>
        </div>
      </div>
    )
  }

  return (
    <AccountAddressesList
      key={JSON.stringify([network, walletId, accountId, location.key, requestedIncognito])}
      network={network}
      walletId={walletId}
      accountId={accountId}
      active={walletId === activeWalletId && accountId === activeAccountId}
      receive={receive}
      requestedIncognito={requestedIncognito}
      preferredReceiveScheme={preferredReceiveScheme}
    />
  )
}

function AccountAddressesList({
  walletId,
  accountId,
  network,
  active,
  receive,
  requestedIncognito,
  preferredReceiveScheme
}: {
  readonly walletId: string
  readonly accountId: string
  readonly network: typeof DEFAULT_NETWORK
  readonly active: boolean
  readonly receive: boolean
  readonly requestedIncognito: boolean
  readonly preferredReceiveScheme?: AccountNetworkAddressView['scheme']
}) {
  const { navigate } = useNavigate()
  const { copyToClipboard, showToast, isCopied, copyFailed } = useCopyToClipboard()
  const currentShieldedAddress = useWalletStore(
    state => state.getAccount(walletId, accountId)?.networkAddresses?.[network]?.shielded
  )
  const account = useWalletStore(state => state.getAccount(walletId, accountId))
  const wallet = useWalletStore(state => state.wallets.find(item => item.id === walletId))
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const executionMode = useDAppExecutionMode(!receive && active, walletId, accountId, network)
  const [catalogAccount, setCatalogAccount] = useState<AccountNetworksView | null>(null)
  const incognito = getIncognito(catalogAccount, network)
  const [verification, setVerification] = useState<'idle' | 'pending' | 'failed'>('idle')
  const extendIncognito = async () => {
    setVerification('pending')
    const completed = await incognitoSetup.complete().catch(() => false)
    setVerification(completed ? 'idle' : 'failed')
    setLoadAttempt(value => value + 1)
  }
  const defaultMode = !receive && executionMode.state?.mode === 'private' ? 'private' : 'public'
  const [networkQuery, setNetworkQuery] = useState('')
  const availableFamilies = useMemo(manageableSoftwareAccountFamilies, [])
  const canManageNetworks = catalogAccount
    ? catalogAccount.walletSource.kind === 'software'
    : Boolean(
        wallet && account && (wallet.keySource === undefined || wallet.keySource === 'software')
      )
  const missingFamilies =
    canManageNetworks && account
      ? availableFamilies.filter(
          family =>
            !isAccountNetworkEnabled(account, network, family) &&
            (!networkQuery.trim() ||
              missingFamilyRowLabel(family)
                .toLowerCase()
                .includes(networkQuery.trim().toLowerCase()))
        )
      : []
  const [selectedMode, setMode] = useState<'public' | 'private' | null>(
    requestedIncognito ? 'private' : null
  )
  const { t } = useTranslation()
  const [evmExpanded, setEvmExpanded] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<
    'noEnabledNetworkAddresses' | 'loadAccountAddressesFailed' | null
  >(null)
  const [canRetry, setCanRetry] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const bonsai = useBonsaiAddress(walletId, accountId)
  const [qrTarget, setQrTarget] = useState<AddressQrTarget | null>(null)
  const [params] = useSearchParams()
  const receiveChain =
    qrTarget && !qrTarget.displayName ? qrTarget.network.chain.id : params.get('chainId')
  usePortfolioSnapshot(walletId, accountId, {
    enabled: active && receive,
    autoRefresh: false,
    focusedChainId: receiveChain ?? undefined
  })
  const quantumSafeQr = qrTarget !== null && zcashAddressSource(qrTarget.address) === 'bonsai'
  const [privateAddressAction, setPrivateAddressAction] = useState<{
    readonly address: string
    readonly qrTarget?: AddressQrTarget
    readonly copyKey?: string
  } | null>(null)

  useEffect(
    () => setMode(requestedIncognito ? 'private' : null),
    [walletId, accountId, requestedIncognito]
  )

  useEffect(() => {
    let cancelled = false
    setCatalogAccount(null)
    setQrTarget(null)
    setPrivateAddressAction(null)
    setError(null)
    setCanRetry(false)
    setLoading(Boolean(walletId && accountId))

    void (async () => {
      try {
        const catalog = await accountNetworksClient.getCatalog()
        if (cancelled) return
        const entry = catalog?.accounts.find(
          candidate => candidate.walletId === walletId && candidate.accountId === accountId
        )
        if (!entry || entry.networks.length === 0) {
          setError('noEnabledNetworkAddresses')
          return
        }
        setCatalogAccount(entry)
      } catch {
        if (!cancelled) {
          setError('loadAccountAddressesFailed')
          setCanRetry(true)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [walletId, accountId, currentShieldedAddress, loadAttempt])

  const incognitoSetup = useIncognitoSetup(network, walletId, accountId, incognito.canSetup)
  const { showAddresses, canStartSetup } = incognitoPresentation(incognito, incognitoSetup.status)
  const resumeIncognitoSetup = useIncognitoSetupResume(!loading)
  const addressMode = showAddresses ? (selectedMode ?? defaultMode) : 'public'
  useEffect(() => {
    if (showAddresses) return
    setQrTarget(target => (target?.confidential ? null : target))
    setPrivateAddressAction(null)
  }, [showAddresses])

  const filteredNetworks = useMemo(() => {
    const query = networkQuery.trim().toLowerCase()
    const networks = catalogAccount?.networks ?? []
    const visible =
      addressMode === 'private'
        ? [...networks.filter(entry => entry.chain.family === 'zcash'), ...incognito.networks]
        : networks
    return visible.filter(
      network =>
        !query ||
        `${accountNetworkLabel(network)} ${network.chain.displayName}`.toLowerCase().includes(query)
    )
  }, [addressMode, networkQuery, catalogAccount, incognito.networks])
  const evmNetworks = filteredNetworks.filter(network => network.chain.family === 'evm')
  const otherNetworks = filteredNetworks.filter(network => network.chain.family !== 'evm')
  const otherChainNetworks = otherNetworks.filter(network => network.chain.family !== 'zcash')
  const showOtherChains = evmNetworks.length > 0 || otherChainNetworks.length > 0
  const firstEvm = evmNetworks[0]
  const evmAddress =
    firstEvm &&
    (addressMode === 'private' ? firstEvm.privateExecutionAddress : firstEvm.addresses[0]?.value)

  const qrTitle = t(
    qrTarget?.confidential ? 'portfolio.incognitoAddress' : 'portfolio.receivingAddress'
  )
  const renderNetwork = (network: AccountNetworkView) => (
    <AddressNetworkGroup
      key={network.chain.id}
      network={network}
      bonsai={network.chain.family === 'zcash' ? bonsai : undefined}
      preferredReceiveScheme={network.chain.family === 'zcash' ? preferredReceiveScheme : undefined}
      mode={addressMode}
      onCopy={(value, key) => void copyToClipboard(value, key)}
      isCopied={isCopied}
      onCopyPrivateExecution={address => setPrivateAddressAction({ address })}
      onShowQr={target =>
        target.confidential
          ? setPrivateAddressAction({ address: target.address.value, qrTarget: target })
          : setQrTarget(target)
      }
      onOpenSettings={
        network.chain.family === 'zcash'
          ? () => navigate(zcashSettingsPath(walletId, accountId))
          : undefined
      }
    />
  )

  const renderMissingFamily = (family: (typeof availableFamilies)[number]) => {
    const name = family === 'zcash' ? 'Zcash' : family.toUpperCase()
    return (
      <div
        key={family}
        className="flex min-h-[64px] min-w-0 items-center gap-3 border-b border-border/40 py-2"
      >
        {family === 'evm' ? (
          <img src={evmGroupIcon} alt="" aria-hidden="true" className="size-8 shrink-0" />
        ) : (
          <ChainIcon chain={family} width={32} height={32} className="shrink-0 rounded-lg" />
        )}
        <span className="min-w-0 flex-1 truncate text-base font-medium">
          {missingFamilyRowLabel(family)}
        </span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={t('portfolio.addNamedNetwork', { network: name })}
          className="shrink-0"
          onClick={() =>
            navigate(
              family !== 'zcash'
                ? addIncognitoNetworkPath(walletId, accountId, family)
                : `/account-networks?walletId=${encodeURIComponent(walletId)}&accountId=${encodeURIComponent(accountId)}`
            )
          }
        >
          <Icon icon="lucide:plus" width={16} height={16} />
          {t('portfolio.addNetwork', { network: name })}
        </Button>
      </div>
    )
  }

  const labels = useZcashFundingLabels()
  const AddressLoadError = receive ? TransactionNotice : InlineError
  return (
    <div className="page-container">
      <CopyToast show={showToast} error={copyFailed} message={t('portfolio.addressCopied')} />
      <PageHeader
        title={t('portfolio.address')}
        showBack
        rightContent={
          canManageNetworks ? (
            <Tooltip content={t('portfolio.manageNetworks')} side="bottom">
              <button
                type="button"
                aria-label={t('portfolio.manageNetworks')}
                className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/5 hover:text-foreground active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                onClick={() =>
                  navigate(
                    `/account-networks?walletId=${encodeURIComponent(walletId)}&accountId=${encodeURIComponent(accountId)}`
                  )
                }
              >
                <Icon icon="lucide:settings-2" width={16} height={16} />
              </button>
            </Tooltip>
          ) : undefined
        }
      />

      <div className="page-content min-h-0 !px-4 !pt-2">
        <SearchInput
          value={networkQuery}
          onChange={event => setNetworkQuery(event.target.value)}
          placeholder={t('portfolio.searchNetwork')}
          aria-label={t('portfolio.searchNetwork')}
          className="h-[46px] rounded-lg text-sm font-normal leading-[18px]"
          iconSize={18}
        />

        {loading ? (
          <ListSkeleton rows={4} label={t('portfolio.loadingAddresses')} className="mt-5" card />
        ) : error ? (
          <AddressLoadError
            message={t(`portfolio.${error}`)}
            retryLabel={t(receive ? 'portfolio.tryAgain' : 'common.retry')}
            onRetry={canRetry ? () => setLoadAttempt(value => value + 1) : undefined}
            className="mt-5"
          />
        ) : filteredNetworks.length === 0 && missingFamilies.length === 0 ? (
          <p role="status" className="py-10 text-center text-sm leading-5 text-muted">
            {t('portfolio.noMatchingNetworks')}
          </p>
        ) : (
          <div
            role="region"
            className="mt-3 pb-4"
            aria-label={t('portfolio.accountNetworkAddresses')}
          >
            {!receive && incognito.canExtend && !networkQuery.trim() && (
              <>
                <Button
                  className="w-full"
                  variant="outline"
                  disabled={verification === 'pending'}
                  onClick={() => void extendIncognito()}
                >
                  <Icon icon="lucide:shield-check" width={16} />
                  {t('hardware.extendIncognito')}
                </Button>
                {verification === 'failed' && (
                  <p role="alert" className="mt-2 text-sm text-danger">
                    {t('hardware.walletCheckFailed')}
                  </p>
                )}
              </>
            )}
            {missingFamilies.includes('zcash') && renderMissingFamily('zcash')}
            {otherNetworks.filter(network => network.chain.family === 'zcash').map(renderNetwork)}
            {missingFamilies
              .filter(family => family !== 'zcash' && family !== 'near')
              .map(renderMissingFamily)}
            {showOtherChains && (
              <div className="mt-3 flex min-h-10 min-w-0 items-center justify-between gap-2 border-t border-border/40 pt-2">
                <h2 className="min-w-0 text-sm text-wallet-secondary">
                  {t('portfolio.otherChains')}
                </h2>
                <div className="flex shrink-0 items-center gap-1">
                  {showAddresses ? (
                    <>
                      <div
                        role="group"
                        aria-label={t('portfolio.otherChainsAddressMode')}
                        className="flex h-8 shrink-0 gap-0.5 rounded-md bg-card p-0.5"
                      >
                        <button
                          type="button"
                          aria-pressed={addressMode === 'public'}
                          onClick={() => setMode('public')}
                          className={cn(
                            'wallet-interactive min-w-[55px] rounded px-1.5 text-xs font-medium hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2',
                            addressMode === 'public'
                              ? 'bg-foreground/15 text-foreground'
                              : 'text-muted'
                          )}
                        >
                          {t('portfolio.public')}
                        </button>
                        <button
                          type="button"
                          aria-pressed={addressMode === 'private'}
                          onClick={() => setMode('private')}
                          className={cn(
                            'wallet-interactive min-w-[55px] whitespace-nowrap rounded px-1.5 text-xs font-medium enabled:hover:bg-white/10 enabled:active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-40',
                            addressMode === 'private' ? 'bg-wallet-mode text-white' : 'text-muted'
                          )}
                        >
                          Incognito
                        </button>
                      </div>
                      {addressMode === 'private' && <PrivateAddressRisk />}
                    </>
                  ) : incognito.canSetup ? (
                    incognitoSetup.status === 'error' ? (
                      <Button type="button" variant="outline" onClick={incognitoSetup.retry}>
                        {t('common.retry')}
                      </Button>
                    ) : incognitoSetup.status === 'loading' ? (
                      <div role="status" aria-label={t('portfolio.loadingIncognitoSetup')}>
                        <Skeleton className="h-8 w-28" />
                      </div>
                    ) : canStartSetup ? (
                      <IncognitoSetupButton
                        complete={incognitoSetup.complete}
                        autoOpen={resumeIncognitoSetup && canStartSetup}
                        onCompleted={
                          incognito.requiresBinding
                            ? () => setLoadAttempt(value => value + 1)
                            : undefined
                        }
                      />
                    ) : null
                  ) : null}
                </div>
              </div>
            )}
            {firstEvm && (
              <div className="mt-2">
                {evmExpanded ? (
                  <button
                    type="button"
                    aria-expanded="true"
                    onClick={() => setEvmExpanded(false)}
                    className="wallet-interactive flex h-12 w-full items-center justify-between text-left text-base font-medium text-muted hover:bg-white/5 hover:text-foreground active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                  >
                    <span>Ethereum &amp; EVM</span>
                    <Icon icon="lucide:chevron-up" width={16} height={16} />
                  </button>
                ) : (
                  <div className="flex min-h-[68px] items-center gap-[13px]">
                    <img
                      src={evmGroupIcon}
                      alt=""
                      aria-hidden="true"
                      width={32}
                      height={32}
                      className="size-8 shrink-0"
                    />
                    <button
                      type="button"
                      aria-expanded="false"
                      onClick={() => setEvmExpanded(true)}
                      className="wallet-interactive min-w-0 flex-1 rounded-md text-left hover:bg-white/5 active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                    >
                      <span className="flex items-center gap-1.5 text-base font-medium leading-[21px]">
                        Ethereum &amp; EVM{' '}
                        <Icon
                          icon="lucide:chevron-down"
                          width={14}
                          height={14}
                          className="text-muted"
                        />
                      </span>
                      {evmAddress ? (
                        <AddressValue
                          value={evmAddress}
                          className="mt-0.5 block text-xs leading-4 text-muted"
                        />
                      ) : (
                        <span className="mt-0.5 block text-xs text-muted">—</span>
                      )}
                    </button>
                    {evmAddress && (
                      <div className="flex shrink-0">
                        <button
                          type="button"
                          title={t('portfolio.copyAddress')}
                          aria-label={t('portfolio.copyTypedAddress', {
                            network: 'EVM',
                            type:
                              addressMode === 'public'
                                ? t('portfolio.addressModePublic')
                                : 'Incognito'
                          })}
                          onClick={() =>
                            addressMode === 'private'
                              ? setPrivateAddressAction({ address: evmAddress })
                              : void copyToClipboard(evmAddress, 'evm-header')
                          }
                          className="wallet-interactive flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-white/10 hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                        >
                          <CopyFeedbackIcon
                            copied={isCopied('evm-header')}
                            width={17}
                            height={17}
                          />
                        </button>
                        <button
                          type="button"
                          title={t('portfolio.showQr')}
                          aria-label={t('portfolio.showTypedAddressQr', {
                            network: 'EVM',
                            type:
                              addressMode === 'public'
                                ? t('portfolio.addressModePublic')
                                : 'Incognito'
                          })}
                          onClick={() => {
                            const target = firstEvm.addresses[0]
                            if (!target || !evmAddress) return
                            const qr = {
                              network: firstEvm,
                              address:
                                addressMode === 'private'
                                  ? { ...target, value: evmAddress }
                                  : target,
                              displayName: 'Ethereum & EVM',
                              confidential: addressMode === 'private'
                            }
                            if (addressMode === 'private')
                              setPrivateAddressAction({ address: evmAddress, qrTarget: qr })
                            else setQrTarget(qr)
                          }}
                          className="wallet-interactive flex size-[26px] items-center justify-center rounded-md text-muted hover:bg-white/10 hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                        >
                          <Icon icon="lucide:qr-code" width={17} height={17} />
                        </button>
                      </div>
                    )}
                  </div>
                )}
                {evmExpanded && evmNetworks.map(renderNetwork)}
              </div>
            )}
            {otherChainNetworks.map(renderNetwork)}
            {missingFamilies.includes('near') && renderMissingFamily('near')}
          </div>
        )}
      </div>

      <Dialog
        open={qrTarget !== null && (!quantumSafeQr || qrTarget.address.value === bonsai)}
        onOpenChange={open => {
          if (!open) setQrTarget(null)
        }}
      >
        <DialogContent
          position="bottom"
          showCloseButton={quantumSafeQr}
          scroll="body"
          className={cn('gap-0 p-0', quantumSafeQr && 'home-wallet-sheet bg-background')}
        >
          {qrTarget && (
            <>
              <DialogTitle className="sr-only">{qrTitle}</DialogTitle>
              <ReceivingAddressLayout
                title={qrTitle}
                closeLabel={t('portfolio.closeReceivingAddress')}
                sheet={quantumSafeQr}
                onClose={quantumSafeQr ? undefined : () => setQrTarget(null)}
                qrValue={qrTarget.address.value}
                qrSize={quantumSafeQr ? 164 : undefined}
                qrLabel={t('portfolio.namedAddressQr', {
                  name: qrTarget.displayName ?? qrTarget.network.chain.displayName
                })}
                identity={
                  <div
                    className={cn('flex min-w-0 items-center', quantumSafeQr ? 'gap-2' : 'gap-3')}
                  >
                    <AccountAvatar
                      walletId={walletId}
                      className={cn(
                        'shrink-0 rounded-full object-cover',
                        quantumSafeQr ? 'size-9' : 'size-10'
                      )}
                    />
                    <div className="min-w-0">
                      <p
                        className={cn(
                          'truncate font-medium',
                          quantumSafeQr ? 'text-sm' : 'text-base'
                        )}
                      >
                        {walletId && accountId && catalogAccount
                          ? getAccountDisplayName(
                              walletId,
                              accountId,
                              catalogAccount.accountDisplayName,
                              accountDisplayNames
                            )
                          : t('portfolio.account')}
                      </p>
                      <p
                        className={cn(
                          'flex items-center gap-1.5 text-muted',
                          quantumSafeQr ? 'text-xs' : 'text-sm'
                        )}
                      >
                        <ChainIcon
                          chain={accountNetworkIconChain(qrTarget.network)}
                          width={16}
                          height={16}
                          className="size-4 rounded-sm"
                        />
                        <span className="truncate">
                          {qrTarget.displayName ?? accountNetworkLabel(qrTarget.network)}
                        </span>
                      </p>
                    </div>
                  </div>
                }
                beforeQr={
                  quantumSafeQr && (
                    <div className="flex justify-center">
                      <ZcashFundingBadge address={qrTarget.address.value} showIcon />
                    </div>
                  )
                }
                warning={
                  quantumSafeQr ? undefined : qrTarget.confidential ||
                    qrTarget.address.privacy === 'transparent' ? (
                    <DialogDescription asChild>
                      <TransactionNotice
                        tone="warning"
                        message={
                          qrTarget.confidential
                            ? t('portfolio.incognitoAddressWarning')
                            : t('portfolio.publicAddressWarning')
                        }
                      />
                    </DialogDescription>
                  ) : (
                    <DialogDescription className="sr-only">
                      {t('portfolio.scanToReceive')}
                    </DialogDescription>
                  )
                }
              >
                {quantumSafeQr ? (
                  <DialogDescription className="mt-4 text-center text-sm leading-[18px] text-muted">
                    {t(
                      preferredReceiveScheme !== 'zcash-transparent-p2pkh'
                        ? 'portfolio.defaultQuantumSafeAddressDescription'
                        : 'portfolio.quantumSafeAddressDescription'
                    )}
                  </DialogDescription>
                ) : (
                  <h2 className="mt-5 text-center text-xl font-medium leading-7">
                    {t('portfolio.typedAddress', {
                      network: qrTarget.displayName ?? accountNetworkLabel(qrTarget.network),
                      type: qrTarget.confidential
                        ? 'Incognito'
                        : qrTarget.network.chain.family === 'evm'
                          ? t('portfolio.addressModePublic')
                          : accountNetworkAddressLabel(qrTarget.network, qrTarget.address, labels)
                    })}
                  </h2>
                )}
                <div
                  className={cn(
                    'flex w-full min-w-0 items-center gap-3 rounded-lg border border-white/10 px-3',
                    quantumSafeQr ? 'mt-3 bg-foreground/5 py-2.5' : 'mt-4 bg-wallet-surface py-3'
                  )}
                >
                  <p
                    className={cn(
                      'min-w-0 flex-1 break-all font-mono text-xs text-foreground',
                      quantumSafeQr ? 'leading-[18px]' : 'max-h-24 overflow-y-auto leading-5'
                    )}
                    title={qrTarget.address.value}
                  >
                    {qrTarget.address.value}
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    className={cn(
                      'shrink-0 px-3',
                      quantumSafeQr ? 'h-9 bg-wallet-selected hover:bg-wallet-selected/80' : 'h-10'
                    )}
                    onClick={() =>
                      qrTarget.confidential
                        ? setPrivateAddressAction({
                            address: qrTarget.address.value,
                            copyKey: 'qr-address'
                          })
                        : void copyToClipboard(qrTarget.address.value, 'qr-address', {
                            toastOnSuccess: true
                          })
                    }
                  >
                    <CopyFeedbackIcon copied={isCopied('qr-address')} width={17} height={17} />
                    {t(isCopied('qr-address') ? 'portfolio.copied' : 'common.copy')}
                  </Button>
                </div>
                {quantumSafeQr && (
                  <TransactionNotice
                    tone="warning"
                    className="mt-3 w-full px-2.5 py-3 text-sm leading-[18px]"
                    message={
                      <div className="flex gap-2">
                        <Icon
                          icon="lucide:info"
                          width={14}
                          className="mt-1 shrink-0"
                          aria-hidden="true"
                        />
                        <span>
                          {t('portfolio.quantumSafeReceiveWarning', {
                            source: labels.transparent
                          })}
                        </span>
                      </div>
                    }
                  />
                )}
              </ReceivingAddressLayout>
            </>
          )}
        </DialogContent>
      </Dialog>

      <PrivateAddressWarningDialog
        address={privateAddressAction?.address ?? null}
        showQr={Boolean(privateAddressAction?.qrTarget)}
        onClose={() => setPrivateAddressAction(null)}
        onConfirm={() => {
          if (!privateAddressAction) return
          if (privateAddressAction.qrTarget) {
            setQrTarget(privateAddressAction.qrTarget)
            setPrivateAddressAction(null)
          } else {
            void copyToClipboard(
              privateAddressAction.address,
              privateAddressAction.copyKey ?? 'private-confirm',
              { toastOnSuccess: true }
            ).then(copied => {
              if (copied) setPrivateAddressAction(null)
            })
          }
        }}
      />
    </div>
  )
}
