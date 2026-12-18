import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Icon } from '@iconify/react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { useIncognitoSetupStore } from '@/store/incognito-setup-store'
import { useWalletStore } from '@/store/wallet-store'
import { useBonsaiAddress } from '@/popup/hooks/usePortfolioSnapshot'
import { useSettingsStore } from '@/store/settings-store'
import { useTranslation } from '@/i18n'
import { getAccountDisplayName, formatSortAddress } from '@/lib/format'
import type {
  AccountNetworkView,
  AccountNetworksCatalogView
} from '@/popup/services/account-networks-client'
import {
  accountNetworkIconChain,
  accountNetworkLabel,
  evmExecutionAddresses,
  receivingAddresses,
  zcashAddressSource,
  zcashSettingsPath
} from '@/popup/services/account-network-presentation'
import {
  buildAccountSwitcherGroups,
  type SwitcherAccount
} from '@/popup/services/account-list-model'
import type { AccountSwitchProps } from '@/popup/hooks/useAccountSwitch'
import type { NearPrivateSendKeySource } from '@/popup/services/near-send-routing'
import {
  nearIncognitoReceiveUnavailableMessage,
  revealNearIncognitoAddress,
  selectNearReceiveAddress
} from '@/popup/services/near-send-receive-page'
import { useNavigate } from '@/popup/provider/Router'
import { CopyFeedbackIcon, CopyToast, useCopyToClipboard } from '../common/CopyToast'
import { ChainIcon } from '../common/ChainIcon'
import { TokenIcon } from '../tokens/TokenIcon'
import {
  LegacyAddressToggle,
  useZcashFundingLabels,
  ZcashFundingBadge
} from '../zcash/ZcashFundingBadge'
import evmGroupIcon from '@/images/figma-evm-group.svg'
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover'
import { Skeleton } from '../ui/skeleton'
import { cn } from '@/lib/utils'
import type { ActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { AccountAvatar as AccountAvatarImage } from './AccountAvatar'
import { PrivateAddressWarningDialog } from './PrivateAddressWarningDialog'
import { IncognitoSetupButton, IncognitoSetupDialog } from './IncognitoSetupButton'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'

function SidebarIcon({ kind }: { readonly kind: 'back' | 'accounts' | 'settings' }) {
  if (kind === 'back')
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="21"
        height="21"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m15 18-6-6 6-6" />
      </svg>
    )
  if (kind === 'accounts')
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3" y="6" width="18" height="15" rx="2" />
        <path d="M3 10h18M7 6V4a2 2 0 0 1 2-2h9" />
        <path d="M16 15h2" />
      </svg>
    )
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" />
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="2" />
    </svg>
  )
}

function AccountAvatar({
  name,
  walletId,
  size = 24,
  active = false
}: {
  readonly name: string
  readonly walletId: string | null
  readonly size?: number
  readonly active?: boolean
}) {
  return (
    <AccountAvatarImage
      walletId={walletId}
      width={size}
      height={size}
      className={cn(
        'shrink-0 rounded-full object-cover ring-2 ring-offset-2 ring-offset-wallet-surface motion-safe:transition-[box-shadow,filter] motion-safe:duration-160',
        active
          ? 'ring-primary group-hover:ring-4 group-focus-visible:ring-4'
          : 'ring-transparent group-hover:ring-primary/70 group-focus-visible:ring-primary/70'
      )}
      title={name}
    />
  )
}

type OtherChainPreview =
  | Readonly<{
      kind: 'address'
      network: AccountNetworkView
      value: string
      confidential: boolean
    }>
  | Readonly<{
      kind: 'unavailable'
      network: AccountNetworkView
      message: string
    }>
  | Readonly<{
      kind: 'setup'
      network: AccountNetworkView
    }>

function nearPreviewKeySource(kind: SwitcherAccount['walletSourceKind']): NearPrivateSendKeySource {
  if (kind === 'hardware') return 'hardware'
  if (kind === 'private-key') return 'imported'
  return 'software'
}

function nearPreviewSelection(
  network: AccountNetworkView,
  mode: 'public' | 'private',
  keySource: NearPrivateSendKeySource
) {
  if (network.chain.family !== 'near') return null
  return selectNearReceiveAddress({
    mode: mode === 'private' ? 'incognito' : 'public',
    keySource,
    mainAccountId:
      network.addresses.find(address => address.preferredForReceive)?.value ??
      network.addresses[0]?.value,
    persistedPeaAccountId: network.privateExecutionAddress
  })
}

function hasNearIncognitoAddress(
  networks: readonly AccountNetworkView[],
  keySource: NearPrivateSendKeySource
): boolean {
  return networks.some(
    network => nearPreviewSelection(network, 'private', keySource)?.status === 'address'
  )
}

function otherChainPreviews(
  networks: readonly AccountNetworkView[],
  mode: 'public' | 'private',
  keySource: NearPrivateSendKeySource,
  incognitoSetupCompleted: boolean
): readonly OtherChainPreview[] {
  return networks.flatMap((network): readonly OtherChainPreview[] => {
    if (network.chain.family === 'zcash' || network.chain.family === 'evm') return []
    if (network.chain.family === 'near') {
      const selection = nearPreviewSelection(network, mode, keySource)
      if (mode !== 'private') {
        return selection?.status === 'address'
          ? [
              {
                kind: 'address' as const,
                network,
                value: selection.address,
                confidential: false
              }
            ]
          : []
      }
      const reveal = revealNearIncognitoAddress({
        selection,
        setupCompleted: incognitoSetupCompleted
      })
      if (reveal?.status === 'address') {
        return [
          {
            kind: 'address' as const,
            network,
            value: reveal.address,
            confidential: true
          }
        ]
      }
      if (reveal?.status === 'setup') return [{ kind: 'setup' as const, network }]
      return [
        {
          kind: 'unavailable' as const,
          network,
          message: nearIncognitoReceiveUnavailableMessage(keySource)
        }
      ]
    }
    if (mode === 'private') return []
    const address =
      network.addresses.find(candidate => candidate.preferredForReceive) ?? network.addresses[0]
    return address
      ? [{ kind: 'address' as const, network, value: address.value, confidential: false }]
      : []
  })
}

function AccountAddressPopover({
  account,
  total,
  onViewDetails,
  defaultEvmMode,
  onCopy,
  onCopyPrivate,
  isCopied,
  copyScope,
  onViewAll,
  onOpenZcashSettings,
  onRequestSetup,
  className,
  addressesStatus
}: {
  readonly account: SwitcherAccount
  readonly total: ReactNode
  readonly onViewDetails: () => void
  readonly defaultEvmMode: 'public' | 'private'
  readonly onCopy: (value: string, key: string) => void
  readonly onCopyPrivate: (value: string, key: string) => void
  readonly isCopied: (key: string) => boolean
  readonly copyScope: string
  readonly onViewAll: () => void
  readonly onOpenZcashSettings: () => void
  readonly onRequestSetup?: () => void
  readonly className?: string
  readonly addressesStatus: 'loading' | 'ready' | 'error'
}) {
  const { t } = useTranslation()
  const [selectedAddressMode, setAddressMode] = useState<'public' | 'private' | null>(null)
  const keyPrefix = `${copyScope}-${account.walletId}-${account.accountId}`
  const keySource = nearPreviewKeySource(account.walletSourceKind)
  const zcash = account.networks.find(network => network.chain.family === 'zcash')
  const evm = account.networks.filter(network => network.chain.family === 'evm')
  const evmAddresses = evmExecutionAddresses(evm)
  const canToggleAddressMode =
    Boolean(evmAddresses.privateAddress) || hasNearIncognitoAddress(account.networks, keySource)
  const network = useWalletStore(state => state.currentNetwork)
  const incognitoSetup = useIncognitoSetup(
    network,
    account.walletId,
    account.accountId,
    canToggleAddressMode
  )
  const incognitoReady = incognitoSetup.status === 'complete'
  const showModeTabs = canToggleAddressMode && incognitoReady
  const addressMode = showModeTabs ? (selectedAddressMode ?? defaultEvmMode) : 'public'
  const otherAddresses = otherChainPreviews(
    account.networks,
    addressMode,
    keySource,
    incognitoReady
  )
  const bonsai = useBonsaiAddress(account.walletId, account.accountId)
  const zcashFundingLabels = useZcashFundingLabels()
  const [legacyExpanded, setLegacyExpanded] = useState(false)
  const { addresses: listedZcashAddresses, legacyToggleAddress } = receivingAddresses(
    zcash,
    bonsai,
    legacyExpanded
  )
  const zcashAddresses = [...listedZcashAddresses].sort(
    (left, right) => Number(left.privacy === 'shielded') - Number(right.privacy === 'shielded')
  )
  const evmAddress =
    addressMode === 'public' ? evmAddresses.mainAddress : evmAddresses.privateAddress
  const showEvmRow =
    evm.length > 0 && (addressMode === 'public' || Boolean(evmAddresses.privateAddress))
  const showOtherChainsHeader = evm.length > 0 || canToggleAddressMode

  return (
    <div
      className={cn(
        '@container z-[70] max-h-[calc(100dvh-24px)] w-[281px] overflow-y-auto overscroll-contain rounded-md border border-white/10 bg-wallet-surface px-3 pb-3 shadow-2xl',
        className
      )}
    >
      <button
        type="button"
        onClick={onViewDetails}
        className="group wallet-interactive -mx-3 mb-3 flex min-h-11 w-[calc(100%+1.5rem)] items-center justify-between gap-2 border-b border-white/10 px-3 py-2 text-left hover:bg-white/6 active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      >
        <span className="flex min-w-0 items-center gap-1 text-sm font-medium group-hover:text-primary group-focus-visible:text-primary">
          <span className="truncate" title={account.name}>
            {account.name}
          </span>
          <Icon icon="lucide:chevron-right" width={14} className="shrink-0" />
          <span className="sr-only">{t('portfolio.accountDetails')}</span>
        </span>
        {total}
      </button>
      {zcash && zcashAddresses.length > 0 && (
        <div className="pb-2">
          <div className="mb-1 flex min-w-0 items-center gap-2.5">
            <TokenIcon symbol="ZEC" nativeChain="zcash" size={26} />
            <p className="flex-1 truncate text-sm leading-[18px]">Zcash</p>
            <button
              type="button"
              aria-label={t('portfolio.openZcashSettings')}
              title={t('portfolio.zcashSettings')}
              onClick={onOpenZcashSettings}
              className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/8 hover:text-foreground active:bg-white/12 focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Icon icon="lucide:settings-2" width={16} height={16} />
            </button>
          </div>
          {zcashAddresses.map(address => {
            const source = zcashAddressSource(address)
            return (
              <div
                key={`${address.scheme}:${address.value}`}
                className="flex min-h-8 min-w-0 items-center py-1"
              >
                {source && <ZcashFundingBadge source={source} />}
                {address.value === legacyToggleAddress && (
                  <LegacyAddressToggle
                    expanded={legacyExpanded}
                    onToggle={() => setLegacyExpanded(expanded => !expanded)}
                  />
                )}
                <span className="ml-auto flex min-w-0 items-center gap-1">
                  <span className="truncate font-mono text-[11px] leading-[18px] text-muted">
                    {formatSortAddress(address.value)}
                  </span>
                  <button
                    type="button"
                    aria-label={t('portfolio.copyTypedAddress', {
                      network: 'Zcash',
                      type: source ? zcashFundingLabels[source] : address.privacy
                    })}
                    title={t('portfolio.copyAddress')}
                    onClick={() => onCopy(address.value, `${keyPrefix}-zcash-${address.scheme}`)}
                    className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/8 hover:text-foreground active:bg-white/12 focus-visible:outline-2 focus-visible:outline-primary"
                  >
                    <CopyFeedbackIcon
                      copied={isCopied(`${keyPrefix}-zcash-${address.scheme}`)}
                      width={14}
                      height={14}
                    />
                  </button>
                </span>
              </div>
            )
          })}
        </div>
      )}
      {showOtherChainsHeader && (
        <div className="pt-1">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-sm leading-[18px] text-wallet-secondary">
              {t('portfolio.otherChains')}
            </span>
            {showModeTabs ? (
              <div
                role="group"
                aria-label={t('portfolio.otherChainsAddressMode')}
                className="flex h-7 rounded-md bg-background p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={addressMode === 'public'}
                  onClick={() => setAddressMode('public')}
                  className={cn(
                    'wallet-interactive rounded px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary active:brightness-90',
                    addressMode === 'public'
                      ? 'bg-wallet-selected text-white hover:brightness-110'
                      : 'text-muted hover:bg-white/6 hover:text-foreground'
                  )}
                >
                  {t('portfolio.public')}
                </button>
                <button
                  type="button"
                  aria-pressed={addressMode === 'private'}
                  onClick={() => setAddressMode('private')}
                  className={cn(
                    'wallet-interactive rounded px-2 text-xs focus-visible:outline-2 focus-visible:outline-primary active:brightness-90',
                    addressMode === 'private'
                      ? 'bg-private text-background hover:brightness-110'
                      : 'text-muted hover:bg-white/6 hover:text-foreground'
                  )}
                >
                  Incognito
                </button>
              </div>
            ) : canToggleAddressMode && incognitoSetup.status !== 'unsupported' ? (
              <div className="shrink-0">
                {incognitoSetup.status === 'available' && (
                  <IncognitoSetupButton
                    complete={onRequestSetup ? undefined : incognitoSetup.complete}
                    onRequestSetup={onRequestSetup}
                    className="h-6 min-h-6 rounded-md px-2 text-xs text-muted"
                  />
                )}
                {incognitoSetup.status === 'loading' && (
                  <Skeleton
                    className="h-7 w-20"
                    aria-label={t('portfolio.loadingIncognitoSetup')}
                  />
                )}
                {incognitoSetup.status === 'error' && (
                  <button
                    type="button"
                    className="text-xs text-primary"
                    onClick={incognitoSetup.retry}
                  >
                    {t('common.retry')}
                  </button>
                )}
              </div>
            ) : null}
          </div>
          {showEvmRow && (
            <div className="grid min-h-10 grid-cols-[26px_minmax(0,1fr)_auto_24px] items-center gap-x-2 gap-y-1 @max-[240px]:grid-cols-[26px_minmax(0,1fr)_24px]">
              <img
                src={evmGroupIcon}
                alt=""
                aria-hidden="true"
                width={26}
                height={26}
                className="size-[26px] shrink-0"
              />
              <span className="min-w-0 text-sm leading-[18px] @max-[240px]:col-span-2">
                Ethereum
                <br />
                &amp; EVM
              </span>
              {(evmAddress || addressMode === 'public') && (
                <span className="whitespace-nowrap font-mono text-xs leading-[18px] text-muted @max-[240px]:col-start-2 @max-[240px]:row-start-2">
                  {evmAddress ? formatSortAddress(evmAddress) : '—'}
                </span>
              )}
              {evmAddress && (
                <button
                  type="button"
                  aria-label={t('portfolio.copyTypedAddress', {
                    network: 'EVM',
                    type: addressMode === 'private' ? 'Incognito' : t('portfolio.addressModePublic')
                  })}
                  title={t('portfolio.copyAddress')}
                  onClick={() =>
                    (addressMode === 'private' ? onCopyPrivate : onCopy)(
                      evmAddress,
                      `${keyPrefix}-evm-${addressMode}`
                    )
                  }
                  className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/8 hover:text-foreground active:bg-white/12 focus-visible:outline-2 focus-visible:outline-primary @max-[240px]:col-start-3 @max-[240px]:row-start-2"
                >
                  <CopyFeedbackIcon
                    copied={isCopied(`${keyPrefix}-evm-${addressMode}`)}
                    width={14}
                    height={14}
                  />
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {otherAddresses.map(row => (
        <div
          key={row.network.chain.id}
          className={cn(
            'min-h-10 border-t border-white/10 py-2',
            row.kind === 'address'
              ? 'grid grid-cols-[26px_minmax(0,1fr)_auto_24px] items-center gap-x-2 @max-[240px]:grid-cols-[26px_minmax(0,1fr)_24px]'
              : 'flex items-center gap-2'
          )}
        >
          <ChainIcon
            chain={accountNetworkIconChain(row.network)}
            width={row.kind === 'address' ? 26 : 22}
            height={row.kind === 'address' ? 26 : 22}
            className={cn(
              'shrink-0 rounded-[4px]',
              row.kind === 'address' ? 'size-[26px]' : 'size-[22px]'
            )}
          />
          <span
            className={cn(
              'min-w-0 text-xs',
              row.kind === 'address' ? 'truncate @max-[240px]:col-span-2' : 'flex-1'
            )}
          >
            <span className="block truncate">{accountNetworkLabel(row.network)}</span>
            {row.kind === 'unavailable' ? (
              <span className="block text-xs leading-4 text-muted">{row.message}</span>
            ) : null}
          </span>
          {row.kind === 'address' && (
            <span className="whitespace-nowrap font-mono text-xs leading-[18px] text-muted @max-[240px]:col-start-2 @max-[240px]:row-start-2">
              {formatSortAddress(row.value)}
            </span>
          )}
          {row.kind === 'address' && (
            <button
              type="button"
              aria-label={
                row.confidential
                  ? t('portfolio.copyTypedAddress', {
                      network: accountNetworkLabel(row.network),
                      type: 'Incognito'
                    })
                  : t('portfolio.copyNetworkAddress', { network: row.network.chain.displayName })
              }
              title={t('portfolio.copyAddress')}
              onClick={() =>
                (row.confidential ? onCopyPrivate : onCopy)(
                  row.value,
                  `${keyPrefix}-${row.network.chain.id}${row.confidential ? '-incognito' : ''}`
                )
              }
              className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/8 hover:text-foreground active:bg-white/12 focus-visible:outline-2 focus-visible:outline-primary @max-[240px]:col-start-3 @max-[240px]:row-start-2"
            >
              <CopyFeedbackIcon
                copied={isCopied(
                  `${keyPrefix}-${row.network.chain.id}${row.confidential ? '-incognito' : ''}`
                )}
                width={14}
                height={14}
              />
            </button>
          )}
        </div>
      ))}
      {account.networks.length === 0 &&
        (addressesStatus === 'loading' ? (
          <div
            role="status"
            aria-label={t('portfolio.loadingAddresses')}
            className="flex items-start gap-2 py-2"
          >
            <Skeleton className="size-[26px] shrink-0 rounded-[5px]" />
            <div className="min-w-0 flex-1 space-y-2.5 pt-1">
              <Skeleton className="h-3 w-14 max-w-full" />
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-2.5 w-14" />
                <Skeleton className="h-2.5 w-24" />
              </div>
            </div>
          </div>
        ) : (
          <p className="py-2 text-center text-xs text-muted" role="status">
            {t(
              addressesStatus === 'error'
                ? 'portfolio.addressesUnavailable'
                : 'portfolio.noAddresses'
            )}
          </p>
        ))}
      <button
        type="button"
        onClick={onViewAll}
        className="wallet-interactive mt-2 flex h-8 w-full items-center justify-center gap-1 rounded-sm border-t border-white/10 pt-1 text-xs text-wallet-secondary hover:bg-white/6 hover:text-white active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary"
      >
        {t('portfolio.viewAll')} <Icon icon="lucide:chevron-right" width={13} height={13} />
      </button>
    </div>
  )
}

export function AccountSwitcher({
  onSwitchAccount,
  switching,
  className,
  accountName,
  renderAccountTotal,
  accountIdentity,
  accountCatalog,
  publicAccountCatalog,
  accountCatalogError,
  defaultEvmMode = 'public'
}: AccountSwitchProps & {
  readonly switching: boolean
  readonly className?: string
  readonly accountName?: string
  readonly renderAccountTotal: (account: SwitcherAccount) => ReactNode
  readonly accountIdentity: ActiveAccountIdentity | null
  readonly accountCatalog: AccountNetworksCatalogView | null
  readonly publicAccountCatalog: AccountNetworksCatalogView | null
  readonly accountCatalogError: boolean
  readonly defaultEvmMode?: 'public' | 'private'
}) {
  const { navigate } = useNavigate()
  const { t } = useTranslation()
  const { copyToClipboard, showToast, isCopied, copyFailed } = useCopyToClipboard()
  const [privateCopy, setPrivateCopy] = useState<{ address: string; key: string } | null>(null)
  const { wallets, accountDisplayNames, currentWalletId, currentAccountId, currentNetwork } =
    useWalletStore()
  const importedAccountPreferences = useSettingsStore(state => state.importedAccountPreferences)
  useLayoutEffect(() => setPrivateCopy(null), [currentWalletId, currentAccountId, currentNetwork])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [addressesOpen, setAddressesOpen] = useState(false)
  const [setupScope, setSetupScope] = useState<DAppExecutionModeScope | null>(null)
  const addressTrigger = useRef<HTMLButtonElement>(null)
  const catalogAccounts = useMemo(
    () =>
      accountCatalog?.accounts ??
      // Account management reads persisted addresses only. Use that catalog for the
      // roster while the full address preview (including private addresses) loads.
      publicAccountCatalog?.accounts.map(account => ({ ...account, networks: [] })) ??
      [],
    [accountCatalog, publicAccountCatalog]
  )
  const addressesStatus = accountCatalog ? 'ready' : accountCatalogError ? 'error' : 'loading'
  const selectedWalletId = accountIdentity?.walletId ?? null
  const selectedAccountId = accountIdentity?.accountId ?? null
  const activeSetupScope =
    setupScope?.network === currentNetwork &&
    setupScope.keyDomainId === selectedWalletId &&
    setupScope.accountId === selectedAccountId
      ? setupScope
      : null
  useLayoutEffect(() => setSetupScope(null), [currentNetwork, selectedWalletId, selectedAccountId])
  const [preview, setPreview] = useState<SwitcherAccount | null>(null)
  const [previewTop, setPreviewTop] = useState(72)
  const previewElement = useRef<HTMLDivElement>(null)
  const previewAnchor = useRef<HTMLButtonElement | null>(null)
  const accountList = useRef<HTMLDivElement>(null)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const addressesCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const addressesOpenedByHover = useRef(false)

  const cancelAddressesClose = useCallback(() => {
    if (addressesCloseTimer.current !== null) {
      clearTimeout(addressesCloseTimer.current)
      addressesCloseTimer.current = null
    }
  }, [])
  const scheduleAddressesClose = useCallback(() => {
    if (!addressesOpenedByHover.current) return
    cancelAddressesClose()
    addressesCloseTimer.current = setTimeout(() => {
      addressesCloseTimer.current = null
      addressesOpenedByHover.current = false
      setAddressesOpen(false)
    }, 180)
  }, [cancelAddressesClose])

  useEffect(() => cancelAddressesClose, [cancelAddressesClose])

  const cancelPreviewTimer = useCallback(() => {
    if (previewTimer.current !== null) {
      clearTimeout(previewTimer.current)
      previewTimer.current = null
    }
  }, [])

  const positionPreview = useCallback(() => {
    const anchor = previewAnchor.current
    if (!anchor) return
    const bounds = anchor.getBoundingClientRect()
    const listBounds = accountList.current?.getBoundingClientRect()
    if (
      !anchor.isConnected ||
      (listBounds && (bounds.bottom <= listBounds.top || bounds.top >= listBounds.bottom))
    ) {
      previewAnchor.current = null
      setPreview(null)
      return
    }
    const height = previewElement.current?.offsetHeight ?? 0
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight
    const maximumTop = Math.max(12, viewportHeight - height - 12)
    setPreviewTop(Math.max(12, Math.min(bounds.top, maximumTop)))
  }, [])

  const showPreview = (account: SwitcherAccount, anchor: HTMLButtonElement, immediate = false) => {
    cancelPreviewTimer()
    const show = () => {
      previewTimer.current = null
      previewAnchor.current = anchor
      setPreview(account)
      positionPreview()
    }
    if (immediate) show()
    else previewTimer.current = setTimeout(show, 80)
  }

  useEffect(() => {
    if (!drawerOpen) {
      cancelPreviewTimer()
      previewAnchor.current = null
      setPreview(null)
    }
    return cancelPreviewTimer
  }, [drawerOpen, cancelPreviewTimer])

  const groups = useMemo(
    () =>
      buildAccountSwitcherGroups({
        importedAccountPreferences,
        wallets,
        catalogAccounts,
        accountDisplayNames,
        currentWalletId: selectedWalletId,
        currentAccountId: selectedAccountId
      }).map(group => ({
        ...group,
        accounts: group.accounts.map(account => ({
          ...account,
          active: account.walletId === selectedWalletId && account.accountId === selectedAccountId
        }))
      })),
    [
      wallets,
      catalogAccounts,
      accountDisplayNames,
      selectedWalletId,
      selectedAccountId,
      importedAccountPreferences
    ]
  )
  const accounts = groups.flatMap(group => group.accounts)
  const previewAccount = preview
    ? accounts.find(
        account => account.walletId === preview.walletId && account.accountId === preview.accountId
      )
    : undefined

  useLayoutEffect(() => {
    const element = previewElement.current
    if (!previewAccount || !element) return
    positionPreview()
    const observer = new ResizeObserver(positionPreview)
    observer.observe(element)
    window.addEventListener('resize', positionPreview)
    window.visualViewport?.addEventListener('resize', positionPreview)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', positionPreview)
      window.visualViewport?.removeEventListener('resize', positionPreview)
    }
  }, [previewAccount, positionPreview])
  const active = accounts.find(account => account.active)
  const retainedActive = wallets
    .find(wallet => wallet.id === selectedWalletId)
    ?.accounts.find(account => account.id === selectedAccountId)
  const activeName =
    active?.name ??
    (retainedActive && selectedWalletId && selectedAccountId
      ? getAccountDisplayName(
          selectedWalletId,
          selectedAccountId,
          retainedActive.name,
          accountDisplayNames
        )
      : accountName) ??
    t('portfolio.accounts')
  const catalogAccount =
    selectedWalletId && selectedAccountId
      ? catalogAccounts.find(
          account =>
            account.walletId === selectedWalletId && account.accountId === selectedAccountId
        )
      : undefined
  const activeAccount =
    active ??
    (selectedWalletId && selectedAccountId
      ? {
          walletId: selectedWalletId,
          accountId: selectedAccountId,
          name: activeName,
          networks: catalogAccount?.networks ?? [],
          walletSourceKind: catalogAccount?.walletSource.kind ?? 'software',
          active: true
        }
      : null)

  const openAccountPage = (page: 'addresses-list' | 'account-detail', account: SwitcherAccount) => {
    setAddressesOpen(false)
    setDrawerOpen(false)
    navigate(
      `/${page}?${new URLSearchParams({ walletId: account.walletId, accountId: account.accountId })}`
    )
  }

  const openZcashSettings = (account: SwitcherAccount) => {
    setAddressesOpen(false)
    setDrawerOpen(false)
    navigate(zcashSettingsPath(account.walletId, account.accountId))
  }

  return (
    <div className={cn('flex min-w-0 items-center gap-[7px]', className)}>
      <CopyToast
        show={showToast}
        error={copyFailed}
        message={t('portfolio.addressCopied')}
        errorMessage={t('common.copyFailed')}
      />
      {activeSetupScope && (
        <IncognitoSetupDialog
          complete={() => useIncognitoSetupStore.getState().complete(activeSetupScope)}
          onClose={() => setSetupScope(null)}
          returnFocus={() => addressTrigger.current?.focus()}
        />
      )}
      <PrivateAddressWarningDialog
        address={privateCopy?.address ?? null}
        onClose={() => setPrivateCopy(null)}
        onConfirm={() => {
          if (!privateCopy) return
          void copyToClipboard(privateCopy.address, privateCopy.key, { toastOnSuccess: true }).then(
            copied => {
              if (copied) setPrivateCopy(null)
            }
          )
        }}
      />
      <DialogPrimitive.Root
        open={drawerOpen}
        onOpenChange={open => {
          setDrawerOpen(open)
          if (open) setAddressesOpen(false)
          if (!open) setPreview(null)
        }}
      >
        <DialogPrimitive.Trigger asChild>
          <button
            type="button"
            aria-label={t('portfolio.chooseWallet')}
            title={t('portfolio.chooseWallet')}
            className="group wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full hover:brightness-110 active:brightness-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <AccountAvatar
              name={activeName}
              walletId={accountIdentity?.walletId ?? null}
              size={28}
            />
          </button>
        </DialogPrimitive.Trigger>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 duration-180 motion-reduce:animate-none" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-[61] flex w-24 flex-col bg-wallet-surface outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 duration-180 motion-reduce:animate-none"
          >
            <DialogPrimitive.Title className="sr-only">
              {t('portfolio.accounts')}
            </DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <button
                type="button"
                aria-label={t('portfolio.closeAccountDrawer')}
                className="wallet-interactive flex h-14 shrink-0 items-center justify-center text-foreground hover:bg-white/6 active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
              >
                <SidebarIcon kind="back" />
              </button>
            </DialogPrimitive.Close>
            <div
              ref={accountList}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
              onScroll={() => {
                cancelPreviewTimer()
                positionPreview()
              }}
            >
              {groups.map(group => (
                <div key={group.id} className="border-b border-white/10 py-2">
                  <p
                    className="mx-3 mb-2 truncate rounded bg-white/10 px-1 py-1 text-center text-xs font-medium text-wallet-secondary"
                    title={group.name}
                  >
                    {group.name}
                  </p>
                  {group.accounts.map(account => (
                    <button
                      key={`${account.walletId}:${account.accountId}`}
                      type="button"
                      aria-label={t('portfolio.switchAccount', { name: account.name })}
                      aria-current={account.active ? 'true' : undefined}
                      onPointerEnter={event => {
                        if (event.pointerType !== 'touch') showPreview(account, event.currentTarget)
                      }}
                      onPointerLeave={cancelPreviewTimer}
                      onFocus={event => showPreview(account, event.currentTarget, true)}
                      onClick={() =>
                        account.active
                          ? setDrawerOpen(false)
                          : onSwitchAccount(account, accountCatalog ?? publicAccountCatalog)
                      }
                      className={cn(
                        'group wallet-interactive flex w-full flex-col items-center gap-1 rounded-lg px-1 py-2 text-center hover:bg-white/6 active:bg-white/10 focus-visible:bg-white/6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary',
                        account.active && 'text-primary'
                      )}
                    >
                      <AccountAvatar
                        name={account.name}
                        walletId={account.walletId}
                        size={42}
                        active={account.active}
                      />
                      <span className="w-full truncate text-[11px] font-medium leading-[14px]">
                        {account.name}
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
            <div
              inert={switching}
              className="flex shrink-0 flex-col items-center gap-2 border-t border-white/10 py-3"
            >
              <button
                type="button"
                aria-label={t('portfolio.accounts')}
                title={t('portfolio.accounts')}
                onClick={() => {
                  setDrawerOpen(false)
                  navigate('/account-list')
                }}
                className="wallet-interactive flex size-10 items-center justify-center rounded-md text-wallet-secondary hover:bg-white/10 hover:text-white active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary"
              >
                <SidebarIcon kind="accounts" />
              </button>
              <button
                type="button"
                aria-label={t('portfolio.settings')}
                title={t('portfolio.settings')}
                onClick={() => {
                  setDrawerOpen(false)
                  navigate('/settings')
                }}
                className="wallet-interactive flex size-10 items-center justify-center rounded-md text-wallet-secondary hover:bg-white/10 hover:text-white active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary"
              >
                <SidebarIcon kind="settings" />
              </button>
            </div>
            {previewAccount && previewAccount.networks.length > 0 && (
              <div
                ref={previewElement}
                role="group"
                aria-label={t('portfolio.addressPreview', { name: previewAccount.name })}
                className="fixed left-[102px] top-0 z-[62] motion-safe:transition-transform motion-safe:duration-180 motion-safe:ease-out"
                style={{ transform: `translateY(${previewTop}px)` }}
              >
                <div className="animate-in fade-in-0 slide-in-from-left-1 duration-140 motion-reduce:animate-none">
                  <AccountAddressPopover
                    key={JSON.stringify([
                      currentNetwork,
                      previewAccount.walletId,
                      previewAccount.accountId
                    ])}
                    account={previewAccount}
                    total={renderAccountTotal(previewAccount)}
                    onViewDetails={() => openAccountPage('account-detail', previewAccount)}
                    defaultEvmMode={defaultEvmMode}
                    addressesStatus={addressesStatus}
                    className="max-w-[calc(100vw-114px)]"
                    onCopy={(value, key) => void copyToClipboard(value, key)}
                    onCopyPrivate={(address, key) => {
                      setDrawerOpen(false)
                      setPrivateCopy({ address, key })
                    }}
                    isCopied={isCopied}
                    copyScope="preview"
                    onViewAll={() => openAccountPage('addresses-list', previewAccount)}
                    onOpenZcashSettings={() => openZcashSettings(previewAccount)}
                  />
                </div>
              </div>
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <Popover
        open={addressesOpen}
        onOpenChange={open => {
          cancelAddressesClose()
          if (!open) addressesOpenedByHover.current = false
          setAddressesOpen(open)
          if (open) setDrawerOpen(false)
        }}
      >
        <PopoverTrigger asChild>
          <button
            ref={addressTrigger}
            type="button"
            aria-label={t('portfolio.chooseAccount', { name: activeName })}
            onPointerEnter={event => {
              if (!switching && event.pointerType === 'mouse') {
                cancelAddressesClose()
                if (!addressesOpen) {
                  addressesOpenedByHover.current = true
                  setAddressesOpen(true)
                }
              }
            }}
            onPointerLeave={event => {
              if (event.pointerType === 'mouse') scheduleAddressesClose()
            }}
            onClick={event => {
              event.preventDefault()
              cancelAddressesClose()
              addressesOpenedByHover.current = false
              setAddressesOpen(false)
              setDrawerOpen(true)
            }}
            className="wallet-interactive flex min-w-0 max-w-[150px] items-center rounded-sm text-sm font-semibold leading-[18px] text-[#e6e8ea] hover:text-primary active:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <span className="min-w-0 truncate">{activeName}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          aria-label={t('portfolio.namedAddresses', { name: activeName })}
          onOpenAutoFocus={event => {
            if (addressesOpenedByHover.current) event.preventDefault()
          }}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse') cancelAddressesClose()
          }}
          onPointerLeave={event => {
            if (event.pointerType === 'mouse') scheduleAddressesClose()
          }}
          className="!z-[70] !w-[281px] !rounded-md !border-0 !bg-wallet-surface !p-0 !shadow-2xl"
        >
          {activeAccount && (
            <AccountAddressPopover
              key={JSON.stringify([
                currentNetwork,
                activeAccount.walletId,
                activeAccount.accountId
              ])}
              account={activeAccount}
              total={renderAccountTotal(activeAccount)}
              onViewDetails={() => openAccountPage('account-detail', activeAccount)}
              defaultEvmMode={defaultEvmMode}
              addressesStatus={addressesStatus}
              onCopy={(value, key) => void copyToClipboard(value, key)}
              onCopyPrivate={(address, key) => {
                setAddressesOpen(false)
                setPrivateCopy({ address, key })
              }}
              isCopied={isCopied}
              copyScope="active"
              onViewAll={() => openAccountPage('addresses-list', activeAccount)}
              onOpenZcashSettings={() => openZcashSettings(activeAccount)}
              onRequestSetup={() => {
                addressesOpenedByHover.current = false
                cancelAddressesClose()
                setAddressesOpen(false)
                setSetupScope({
                  network: currentNetwork,
                  keyDomainId: activeAccount.walletId,
                  accountId: activeAccount.accountId
                })
              }}
              className="!w-full"
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
