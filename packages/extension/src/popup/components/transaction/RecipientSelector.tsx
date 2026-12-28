import { useTranslation } from '@/i18n'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { formatSortAddress } from '@/lib/format'
import { resolveEvmAddressRole } from '@/core/accounts/evm-address-role'
import { resolveNearDirectoryAddressRole } from '@/core/accounts/near-address-role'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  accountNetworksClient,
  type AccountNetworksCatalogView
} from '@/services/account/account-networks-client'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { useAddressBookStore } from '@/store/address-book-store'
import { incognitoSetupScopeKey, useIncognitoSetupStore } from '@/store/incognito-setup-store'
import { watchIncognitoSetup } from '@/services/wallet/incognito-setup'
import { useWalletStore } from '@/store/wallet-store'
import { useZcashReceivingWallets } from '@/popup/hooks/usePortfolioSnapshot'
import { useSettingsStore } from '@/store/settings-store'
import { AddAddressDialog } from '../address-book/AddAddressDialog'
import {
  getAddressBookContactIconChain,
  getAddressBookNetworkChoice,
  getAddressBookNetworkChoices
} from '@/services/send/address-book-network'
import { TransactionNotice } from './TransactionNotice'
import { ChainIcon } from '../common/ChainIcon'
import { Button } from '../ui/button'
import { SearchInput } from '../ui/input'
import { ListSkeleton } from '../ui/skeleton'
import { Tabs, TabsContent } from '../ui/tabs'
import { PageTabsList, PageTabsTrigger } from '../common/PageTabs'
import { Tooltip } from '../ui/tooltip'
import { ExecutionAccountBadge } from '../account/ExecutionAccountSelector'
import { useZcashFundingLabels, ZcashFundingBadge } from '../zcash/ZcashFundingBadge'
import { zcashAddressSource } from '@/services/account/account-network-presentation'
import { buildAccountSwitcherGroups } from '@/services/account/account-list-model'
import {
  buildMyAccountRecipientGroups,
  buildMyWalletRecipientGroups,
  buildSavedRecipientList,
  getMyAccountRecipientUnavailableReason
} from '@/services/send/recipient-selector-model'

const EMPTY_ADDRESSES: readonly string[] = Object.freeze([])
const EMPTY_INCOGNITO_SCOPES: readonly DAppExecutionModeScope[] = Object.freeze([])
function addressSchemeLabel(scheme: string): string | null {
  const labels: Readonly<Record<string, string>> = Object.freeze({
    'bitcoin-p2pkh': 'Legacy',
    'bitcoin-p2sh-p2wpkh': 'Nested SegWit',
    'bitcoin-p2wpkh': 'Native SegWit',
    'bitcoin-p2tr': 'Taproot'
  })
  return labels[scheme] ?? null
}

function EmptyState({
  icon,
  title,
  description,
  action
}: {
  readonly icon: string
  readonly title: string
  readonly description?: string
  readonly action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center px-4 py-8 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-card text-muted">
        <Icon icon={icon} width={22} height={22} />
      </div>
      <p className="mt-3 text-sm font-medium text-muted">{title}</p>
      {description && (
        <p className="mt-1 max-w-[250px] text-xs leading-5 text-muted">{description}</p>
      )}
      {action}
    </div>
  )
}

export function RecipientSelector({
  chainId,
  excludeAddresses = EMPTY_ADDRESSES,
  includeUnavailableAccounts = true,
  includeCurrentAccount = false,
  sendingAddress,
  disablePrivateExecutionAddresses = false,
  recipientExecutionMode,
  onSelect
}: {
  readonly chainId: string
  readonly excludeAddresses?: readonly string[]
  readonly includeUnavailableAccounts?: boolean
  readonly includeCurrentAccount?: boolean
  readonly sendingAddress?: string
  readonly disablePrivateExecutionAddresses?: boolean
  readonly recipientExecutionMode?: 'main' | 'private'
  readonly onSelect: (address: string, displayName?: string) => void
}) {
  const contacts = useAddressBookStore(state => state.contacts)
  const zcashFundingLabels = useZcashFundingLabels()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const wallets = useWalletStore(state => state.wallets)
  const importedAccountPreferences = useSettingsStore(state => state.importedAccountPreferences)
  const accountDisplayNames = useWalletStore(state => state.accountDisplayNames)
  const [catalog, setCatalog] = useState<AccountNetworksCatalogView | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [addingAddress, setAddingAddress] = useState(false)
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const availableAddressBookNetworks = useMemo(
    () => getAddressBookNetworkChoices(catalog),
    [catalog]
  )
  const addressBookNetwork = useMemo(
    () =>
      availableAddressBookNetworks.find(choice => choice.chainId === chainId) ??
      getAddressBookNetworkChoice(chainId),
    [chainId, availableAddressBookNetworks]
  )
  const addressBookNetworks = useMemo(() => {
    if (!addressBookNetwork) return []
    const choices = availableAddressBookNetworks.filter(
      choice => choice.family === addressBookNetwork.family
    )
    return choices.some(choice => choice.chainId === chainId)
      ? choices
      : [...choices, addressBookNetwork]
  }, [availableAddressBookNetworks, addressBookNetwork, chainId])

  const loadAccounts = async () => {
    setLoading(true)
    setError(false)
    try {
      setCatalog(await accountNetworksClient.getCatalog())
    } catch {
      setCatalog(null)
      setError(true)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(false)
    void accountNetworksClient
      .getCatalog()
      .then(value => {
        if (!cancelled) setCatalog(value)
      })
      .catch(() => {
        if (!cancelled) {
          setCatalog(null)
          setError(true)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [chainId])

  const receivingWallets = useZcashReceivingWallets(DEFAULT_NETWORK)
  const setupEntries = useIncognitoSetupStore(state => state.entries)
  const incognitoScopes = useMemo(() => {
    if (!catalog) return EMPTY_INCOGNITO_SCOPES
    const scopes: DAppExecutionModeScope[] = []
    for (const account of catalog.accounts) {
      const network = account.networks.find(candidate => candidate.chain.id === chainId)
      if (
        !network?.privateExecutionAddress ||
        (network.chain.family !== 'evm' && network.chain.family !== 'near')
      ) {
        continue
      }
      scopes.push({
        network: currentNetwork,
        keyDomainId: account.walletId,
        accountId: account.accountId
      })
    }
    return scopes
  }, [catalog, chainId, currentNetwork])
  useEffect(() => {
    const unsubscribe = incognitoScopes.map(watchIncognitoSetup)
    return () => {
      for (const stop of unsubscribe) stop()
    }
  }, [incognitoScopes])
  const incognitoReadyAccountKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const scope of incognitoScopes) {
      if (setupEntries.get(incognitoSetupScopeKey(scope)) === 'complete') {
        keys.add(`${scope.keyDomainId}:${scope.accountId}`)
      }
    }
    return keys
  }, [incognitoScopes, setupEntries])
  const accountGroups = useMemo(
    () =>
      buildMyAccountRecipientGroups(catalog, chainId, excludeAddresses, {
        wallets: receivingWallets,
        includeUnavailableAccounts,
        includeCurrentAccount,
        incognitoReadyAccountKeys
      }),
    [
      catalog,
      chainId,
      receivingWallets,
      excludeAddresses,
      includeUnavailableAccounts,
      includeCurrentAccount,
      incognitoReadyAccountKeys
    ]
  )
  const savedRecipients = useMemo(
    () => buildSavedRecipientList(contacts, chainId, DEFAULT_NETWORK, excludeAddresses),
    [chainId, contacts, excludeAddresses]
  )
  const normalizedQuery = query.trim().toLowerCase()
  const walletGroups = useMemo(
    () =>
      buildMyWalletRecipientGroups(
        accountGroups,
        buildAccountSwitcherGroups({
          importedAccountPreferences,
          wallets,
          catalogAccounts: catalog?.accounts ?? [],
          accountDisplayNames,
          currentWalletId: null,
          currentAccountId: null
        })
      ),
    [accountGroups, accountDisplayNames, catalog, wallets, importedAccountPreferences]
  )
  const visibleWalletGroups = walletGroups.flatMap(wallet => {
    const walletMatches = wallet.name.toLowerCase().includes(normalizedQuery)
    const accounts = walletMatches
      ? wallet.accounts
      : wallet.accounts.filter(account =>
          `${account.name} ${account.addresses.map(address => address.value).join(' ')}`
            .toLowerCase()
            .includes(normalizedQuery)
        )
    return accounts.length > 0 ? [{ ...wallet, accounts }] : []
  })
  const isEvm = chainId.startsWith('eip155:')
  const showsExecutionAccounts = isEvm || chainId.startsWith('near:')
  const visibleRecipients = savedRecipients.filter(contact =>
    `${contact.name} ${contact.address}`.toLowerCase().includes(normalizedQuery)
  )

  return (
    <Tabs defaultValue="accounts" className="min-h-0 min-w-0 w-full max-w-full flex-1 gap-0">
      <div className="shrink-0 px-1 pb-3">
        <SearchInput
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={t('send.searchRecipients')}
          aria-label={t('send.searchRecipients')}
          className="h-[46px] rounded-lg text-sm"
          iconSize={18}
        />
      </div>
      <PageTabsList className="w-full shrink-0 border-b border-white/8 px-3">
        <PageTabsTrigger value="accounts">{t('send.myWallets')}</PageTabsTrigger>
        <PageTabsTrigger value="address-book">{t('send.addressBook')}</PageTabsTrigger>
      </PageTabsList>

      <TabsContent
        value="accounts"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-1 py-4"
      >
        {loading ? (
          <ListSkeleton rows={3} label={t('send.loadingAccounts')} className="px-1 py-1" card />
        ) : error ? (
          <TransactionNotice message={t('account.loadFailed')} onRetry={loadAccounts} />
        ) : visibleWalletGroups.length === 0 ? (
          <EmptyState
            icon="lucide:wallet"
            title={t(normalizedQuery ? 'send.noMatchingAccounts' : 'send.noOtherAccounts')}
          />
        ) : (
          <div className="space-y-5 pb-1">
            {visibleWalletGroups.map(wallet => {
              return (
                <section key={wallet.id} aria-label={wallet.name}>
                  <p className="mb-2 truncate px-1 text-xs text-muted" title={wallet.name}>
                    {wallet.name}
                  </p>
                  <div className="space-y-5">
                    {wallet.accounts.map(group => {
                      const displayName = group.name
                      return (
                        <div key={group.key} className="space-y-2">
                          <div className="flex min-w-0 items-center gap-2 px-1">
                            <p
                              className="min-w-0 flex-1 truncate text-sm font-medium"
                              title={displayName}
                            >
                              {displayName}
                            </p>
                            {group.active && (
                              <span className="shrink-0 rounded bg-wallet-selected px-2 py-0.5 text-xs font-medium text-foreground">
                                {t('dapp.current')}
                              </span>
                            )}
                          </div>
                          {group.addresses.length === 0 ? (
                            <div className="rounded-lg bg-card px-3 py-2.5 text-xs text-muted">
                              {t('transaction.unavailableNetwork')}
                            </div>
                          ) : (
                            group.addresses.map(address => {
                              const source = zcashAddressSource(address)
                              const schemeLabel = source
                                ? zcashFundingLabels[source]
                                : addressSchemeLabel(address.scheme)
                              const unavailableReason = getMyAccountRecipientUnavailableReason(
                                address,
                                sendingAddress,
                                disablePrivateExecutionAddresses,
                                showsExecutionAccounts ? recipientExecutionMode : undefined
                              )
                              const addressType = address.executionMode
                                ? address.executionMode === 'private'
                                  ? 'Confidential'
                                  : t('portfolio.public')
                                : schemeLabel
                              const name = addressType
                                ? `${displayName} ${addressType}`
                                : displayName
                              const addressButton = (
                                <button
                                  type="button"
                                  aria-label={
                                    unavailableReason
                                      ? t('transaction.unavailableRecipient', {
                                          name,
                                          reason: unavailableReason
                                        })
                                      : t('transaction.sendTo', { name })
                                  }
                                  aria-disabled={unavailableReason ? true : undefined}
                                  onClick={() => {
                                    if (!unavailableReason) onSelect(address.value, displayName)
                                  }}
                                  className={`flex min-w-0 w-full flex-1 items-center gap-3 rounded-lg border border-transparent bg-card px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary ${unavailableReason ? 'cursor-not-allowed opacity-65' : 'hover:border-primary/20 hover:bg-white/5'}`}
                                >
                                  {source ? (
                                    <ZcashFundingBadge source={source} className="px-2 py-1" />
                                  ) : (
                                    schemeLabel && (
                                      <span className="shrink-0 rounded-md bg-white/5 px-2 py-1 text-[10px] text-muted">
                                        {schemeLabel}
                                      </span>
                                    )
                                  )}
                                  {showsExecutionAccounts && address.executionMode && (
                                    <span className="flex shrink-0 items-center gap-1.5 text-sm">
                                      {address.executionMode === 'private' ? (
                                        <ExecutionAccountBadge mode="private" iconOnly />
                                      ) : (
                                        <Icon
                                          icon="noir:public-assets"
                                          width={16}
                                          height={16}
                                          className="text-muted"
                                        />
                                      )}
                                      {address.executionMode === 'private'
                                        ? 'Incognito'
                                        : t('portfolio.public')}
                                    </span>
                                  )}
                                  <p
                                    className={`min-w-0 flex-1 truncate font-mono text-xs text-foreground ${showsExecutionAccounts ? 'text-right' : ''}`}
                                    title={address.value}
                                  >
                                    {formatSortAddress(address.value)}
                                  </p>
                                  {!showsExecutionAccounts && (
                                    <Icon
                                      icon="lucide:arrow-right"
                                      width={14}
                                      height={14}
                                      className="shrink-0 text-muted"
                                    />
                                  )}
                                </button>
                              )
                              return (
                                <div
                                  key={`${group.key}:${address.scheme}:${address.value}`}
                                  className="flex min-w-0 items-center gap-1"
                                >
                                  {unavailableReason ? (
                                    <Tooltip content={unavailableReason} side="top">
                                      {addressButton}
                                    </Tooltip>
                                  ) : (
                                    addressButton
                                  )}
                                </div>
                              )
                            })
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            })}
          </div>
        )}
      </TabsContent>

      <TabsContent
        value="address-book"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-1 py-4"
      >
        {visibleRecipients.length === 0 ? (
          <EmptyState
            icon="lucide:book-user"
            title={t(normalizedQuery ? 'send.noMatchingRecipients' : 'send.noSavedRecipients')}
            action={
              addressBookNetwork && (
                <Button
                  type="button"
                  variant="secondary"
                  className="mt-5"
                  onClick={() => setAddingAddress(true)}
                >
                  {t('send.addAddress')}
                </Button>
              )
            }
          />
        ) : (
          <div className="space-y-2 pb-1">
            {addressBookNetwork && (
              <button
                type="button"
                onClick={() => setAddingAddress(true)}
                className="ml-auto flex items-center gap-1.5 px-2 pb-2 text-xs text-primary"
              >
                <Icon icon="lucide:plus" width={14} height={14} />
                {t('send.addAddress')}
              </button>
            )}
            {visibleRecipients.map(contact => {
              const recipientRole = isEvm
                ? resolveEvmAddressRole(contact.address, chainId, catalog?.accounts)
                : chainId.startsWith('near:')
                  ? resolveNearDirectoryAddressRole(contact.address, chainId, catalog?.accounts)
                  : 'unknown'
              const unavailableReason = getMyAccountRecipientUnavailableReason(
                {
                  value: contact.address,
                  executionMode:
                    recipientRole === 'public'
                      ? 'main'
                      : recipientRole === 'confidential' || recipientRole === 'incognito'
                        ? 'private'
                        : undefined
                },
                sendingAddress,
                disablePrivateExecutionAddresses,
                showsExecutionAccounts ? recipientExecutionMode : undefined
              )
              const addressButton = (
                <button
                  type="button"
                  aria-label={
                    unavailableReason
                      ? t('transaction.unavailableRecipient', {
                          name: contact.name,
                          reason: unavailableReason
                        })
                      : t('transaction.sendTo', { name: contact.name })
                  }
                  aria-disabled={unavailableReason ? true : undefined}
                  onClick={() => {
                    if (!unavailableReason) onSelect(contact.address, contact.name)
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg border border-transparent bg-card px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-primary ${unavailableReason ? 'cursor-not-allowed opacity-65' : 'hover:border-primary/20 hover:bg-white/5'}`}
                >
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/12 text-sm font-semibold text-primary">
                    {contact.name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{contact.name}</p>
                    <p
                      className="mt-0.5 truncate font-mono text-xs text-foreground"
                      title={contact.address}
                    >
                      {formatSortAddress(contact.address)}
                    </p>
                  </div>
                  <ChainIcon
                    chain={getAddressBookContactIconChain(contact)}
                    width={20}
                    height={20}
                    alt={`${contact.networkName} network`}
                    className="size-5 shrink-0"
                  />
                </button>
              )
              return unavailableReason ? (
                <Tooltip key={contact.id} content={unavailableReason} side="top">
                  {addressButton}
                </Tooltip>
              ) : (
                <div key={contact.id}>{addressButton}</div>
              )
            })}
          </div>
        )}
      </TabsContent>
      <AddAddressDialog
        open={addingAddress}
        onOpenChange={setAddingAddress}
        networks={addressBookNetworks}
        initialChainId={chainId}
      />
    </Tabs>
  )
}
