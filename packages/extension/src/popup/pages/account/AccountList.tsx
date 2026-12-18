import { useTranslation } from '@/i18n'
import { useZcashUsdPrice } from '@/popup/hooks/useAssetPrices'
import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { Button } from '../../components/ui/button'
import { InlineError } from '../../components/common/InlineError'
import { InlineEditableName } from '../../components/account/InlineEditableName'
import { AddWalletContent, type AddWalletAction } from '../../components/account/AddWalletContent'
import { openSoftwareAccountForm } from '../../components/account/AddSoftwareAccountForm'
import { openModal } from '../../provider/ModalManager'
import { nearAddedAccountPath } from '@/core/chains/near/mnemonic-create'
import {
  decideSoftwareAddAccount,
  nearAccountChoicePath,
  softwareMnemonicNearIsOn,
  stageNearAddAccountChoice
} from '@/core/chains/near/near-choice-entry'
import { availableSoftwareAccountFamilies } from '../../services/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useNavigate } from '../../provider/Router'
import { useDialog } from '../../hooks/useDialog'
import { openHardwareConnectTab } from '@/lib/hardware-tab'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { useAccountDataStore } from '@/store/account-data-store'
import { useZcashBalances } from '@/popup/hooks/usePortfolioSnapshot'
import { useSettingsStore } from '@/store/settings-store'
import { getAccountDisplayName } from '@/lib/format'
import { AccountTotalValue } from '../../components/account/AccountTotalValue'
import type { AccountData, WalletItem } from '@/types'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import {
  accountNetworksClient,
  type AccountNetworksCatalogView,
  type AccountNetworkView,
  type AccountNetworksView
} from '../../services/account-networks-client'
import { ChainIcon } from '../../components/common/ChainIcon'
import { accountNetworkIconChain } from '@/popup/services/account-network-presentation'
import { HardwareWalletLogo } from '../../components/hardware/HardwareWalletLogo'
import { nativeHardwareWalletClient } from '../../services/native-hardware-wallet-client'
import {
  AccountPreferenceItems,
  type AccountPreferenceTarget
} from '../../components/account/AccountPreferenceItems'
import { ListSkeleton } from '../../components/ui/skeleton'
import {
  AddAccountZcashHistoryContent,
  type AddAccountZcashHistorySelection
} from '../../components/account/AddAccountZcashHistoryContent'
import type { AccountSwitchProps, AccountSwitchTarget } from '../../hooks/useAccountSwitch'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import {
  accountListKey,
  buildVisibleAccountList,
  hasAccountMenuAddAction,
  resolveAccountPortfolioValue,
  type AccountListItem,
  type WalletAddAccountAction
} from '@/popup/services/account-list-model'

function SelectedAccountIndicator({ selected }: { selected: boolean }) {
  const { t } = useTranslation()
  if (!selected) return null
  return (
    <span
      aria-label={selected ? t('account.current') : undefined}
      className={cn(
        'flex size-[18px] shrink-0 items-center justify-center rounded-full',
        selected && 'bg-foreground text-wallet-surface'
      )}
    >
      {selected && <Icon icon="lucide:check" width={13} height={13} />}
    </span>
  )
}

function AccountChainIcons({ networks }: { networks: readonly AccountNetworkView[] }) {
  const families = new Set<string>()
  const iconNetworks = networks.filter(network => {
    if (families.has(network.chain.family)) return false
    families.add(network.chain.family)
    return true
  })
  if (iconNetworks.length === 0) return null

  return (
    <span className="flex shrink-0 items-center pl-1">
      {iconNetworks.map(network => (
        <ChainIcon
          key={network.chain.family}
          chain={network.chain.family === 'evm' ? 'evm' : accountNetworkIconChain(network)}
          width={19}
          height={19}
          className="-ml-1.5 shrink-0 rounded-[4px] ring-2 ring-background first:ml-0"
        />
      ))}
    </span>
  )
}

export function AccountList({ onSwitchAccount }: AccountSwitchProps) {
  const { t } = useTranslation()
  const { navigate, replace } = useNavigate()
  const { alert, confirm } = useDialog()
  const { wallets, accountDisplayNames, currentNetwork } = useWalletStore()
  const zecPrice = useZcashUsdPrice(currentNetwork)
  const portfolioValues = useAccountDataStore(state => state.portfolioValues)
  const zcashBalances = useZcashBalances()
  const importedAccountPreferences = useSettingsStore(state => state.importedAccountPreferences)
  const balancesHidden = useSettingsStore(state => state.balancesHidden)
  const [loading, setLoading] = useState(true)
  const [networkCatalog, setNetworkCatalog] = useState<AccountNetworksCatalogView | null>(null)
  const [networksLoading, setNetworksLoading] = useState(true)
  const [catalogError, setCatalogError] = useState(false)
  const loadRequest = useRef(0)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})

  const loadCatalog = useCallback(async () => {
    const request = ++loadRequest.current
    setNetworksLoading(true)
    try {
      const nextCatalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
      if (request !== loadRequest.current) return
      setNetworkCatalog(nextCatalog)
      setCatalogError(false)
    } catch {
      if (request === loadRequest.current) setCatalogError(true)
    } finally {
      if (request === loadRequest.current) {
        setLoading(false)
        setNetworksLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
      if (!message || typeof message !== 'object' || !('type' in message)) return
      if (
        message.type === 'ACCOUNT_CONTEXT_CHANGED' ||
        (message.type === 'SYNC_PROGRESS' && 'isSyncing' in message && message.isSyncing === false)
      ) {
        void loadCatalog()
      }
    }
    chrome.runtime.onMessage.addListener(listener)
    void loadCatalog()
    return () => {
      chrome.runtime.onMessage.removeListener(listener)
      loadRequest.current += 1
    }
  }, [loadCatalog])

  const {
    pinnedAccounts,
    hiddenAccounts,
    nativeAccounts,
    regularEntries,
    walletAddAccountActions
  } = buildVisibleAccountList({
    importedAccountPreferences,
    wallets,
    accountDisplayNames,
    nativeAccounts: networkCatalog?.accounts ?? [],
    searchQuery: ''
  })
  const catalogNetworksByAccount = new Map(
    (networkCatalog?.accounts ?? []).map(account => [
      accountListKey(account.walletId, account.accountId),
      account.networks
    ])
  )

  const [addingWalletId, setAddingWalletId] = useState<string | null>(null)
  const [removingWalletId, setRemovingWalletId] = useState<string | null>(null)

  const handleAccountSelect = (target: AccountSwitchTarget) => {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const activeAccount = resolveEffectiveActiveAccountIdentity({
      currentWalletId,
      currentAccountId,
      nativeAccount: networkCatalog?.accounts.find(account => account.active) ?? null
    })
    if (
      activeAccount?.walletId === target.walletId &&
      activeAccount.accountId === target.accountId
    ) {
      replace('/')
      return
    }

    onSwitchAccount(target, networkCatalog)
  }

  const handleAddWallet = async () => {
    const action = await openModal<AddWalletAction | undefined>({
      className:
        'flex max-h-[calc(100%-16px)] flex-col gap-6 rounded-t-[20px] border-0 bg-popover px-4 pb-10 pt-5 [&>[data-slot=dialog-close]]:right-3 [&>[data-slot=dialog-close]]:top-4 [&>[data-slot=dialog-close]]:opacity-100 [&>[data-slot=dialog-close]>svg]:size-6',
      body: resolve => <AddWalletContent onSelect={resolve} />
    })

    if (action === 'import') {
      navigate('/import-wallet')
    } else if (action === 'private-key') {
      navigate('/import-private-key')
    } else if (action === 'create') {
      navigate('/add-wallet')
    } else if (action === 'ledger' || action === 'keystone') {
      openHardwareConnectTab(action)
    }
  }

  const handleWalletRename = async (walletId: string, name: string) => {
    await nativeHardwareWalletClient.renameWallet(walletId, name)
  }

  const handleAccountRename = async (walletId: string, accountId: string, name: string) => {
    await zcashWalletRuntimeClient.renameAccount(walletId, accountId, name)
  }

  const handleNativeWalletRemove = async (account: AccountNetworksView) => {
    const catalogAccounts = networkCatalog?.accounts
    const removesLastWallet =
      catalogAccounts != null &&
      catalogAccounts.some(item => item.walletId === account.walletId) &&
      !catalogAccounts.some(item => item.walletId !== account.walletId)
    const ok = await confirm({
      title: t('account.removeWallet'),
      message: removesLastWallet
        ? t('account.removeLastWalletWarning', { name: account.walletDisplayName })
        : t('account.removeHardwareWarning', { name: account.walletDisplayName }),
      confirmText: t('common.remove'),
      variant: 'danger'
    })
    if (!ok) return
    setRemovingWalletId(account.walletId)
    try {
      await nativeHardwareWalletClient.removeWallet(account.walletId)
      await rehydrateWalletStore()
      const retained = useWalletStore.getState().wallets.length > 0
      const native = retained ? false : await accountNetworksClient.hasWallet()
      if (!retained && !native) replace('/onboarding')
      else await loadCatalog()
    } catch (error) {
      await alert({
        title: t('account.removeWalletFailed'),
        message: error instanceof Error ? error.message : t('account.walletNotRemoved')
      })
    } finally {
      setRemovingWalletId(null)
    }
  }

  const handleAddSoftwareAccount = async (walletId: string) => {
    if (addingWalletId) return
    let accountCreated = false
    try {
      setAddingWalletId(walletId)
      const draft = await zcashWalletRuntimeClient.getSoftwareAccountDraft(walletId)
      const wallet = wallets.find(item => item.id === walletId)
      const nearFlow =
        decideSoftwareAddAccount(
          softwareMnemonicNearIsOn({
            nearChainEnabled: availableSoftwareAccountFamilies().includes('near'),
            keySource: wallet?.keySource,
            accounts: wallet?.accounts ?? [],
            network: currentNetwork === 'testnet' ? 'testnet' : 'mainnet'
          })
        ) === 'choose-near-account'
      const selection = await openSoftwareAccountForm({
        walletId,
        network: currentNetwork === 'testnet' ? 'testnet' : 'mainnet',
        nearFlow,
        derivationIndex: draft.derivationIndex,
        occupiedIndexes: draft.occupiedIndexes
      })
      if (!selection) return

      const inspection = await zcashWalletRuntimeClient.inspectNextAccountHistory(
        walletId,
        selection.derivationIndex
      )
      let birthdayHeight = inspection.birthdayHeight

      if (inspection.status === 'unknown' || birthdayHeight === undefined) {
        const history = await openModal<AddAccountZcashHistorySelection | undefined>({
          className: 'max-h-[85vh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 p-0',
          body: resolve => (
            <AddAccountZcashHistoryContent
              priorUsageDetected={inspection.status === 'used'}
              onConfirm={resolve}
            />
          )
        })
        if (!history) return
        birthdayHeight = history.mode === 'restore' ? history.birthdayHeight : undefined
      }

      if (nearFlow) {
        await stageNearAddAccountChoice({
          kind: 'add-account',
          walletId,
          derivationIndex: selection.derivationIndex,
          accountName: selection.accountName,
          ...(birthdayHeight === undefined ? {} : { birthdayHeight })
        })
        navigate(
          nearAccountChoicePath({
            kind: 'add-account',
            walletId,
            derivationIndex: selection.derivationIndex
          })
        )
        return
      }

      const added = await zcashWalletRuntimeClient.addAccount(walletId, {
        accountName: selection.accountName,
        expectedDerivationIndex: selection.derivationIndex,
        ...(birthdayHeight === undefined ? {} : { birthdayHeight })
      })
      accountCreated = true
      await zcashWalletRuntimeClient.switchAccount(walletId, added.accountId)
      replace(added.nearNamedAccount ? nearAddedAccountPath(walletId, added.accountId) : '/')
    } catch (e) {
      console.error('Failed to add account:', e)
      await alert({
        title: accountCreated ? t('account.switchFailed') : t('account.setupIncomplete'),
        message:
          e instanceof Error
            ? e.message
            : accountCreated
              ? t('account.selectionFailed')
              : t('account.setupFailed')
      })
    } finally {
      setAddingWalletId(null)
    }
  }

  const handleAddAccount = (action: WalletAddAccountAction | null | undefined) => {
    if (!action) return
    void handleAddSoftwareAccount(action.walletId)
  }

  function renderNativeAccount(account: AccountNetworksView) {
    return (
      <NativeAccountItem
        key={accountListKey(account.walletId, account.accountId)}
        account={account}
        removing={removingWalletId === account.walletId}
        onSelect={handleAccountSelect}
        onRename={name => handleAccountRename(account.walletId, account.accountId, name)}
        onRemove={handleNativeWalletRemove}
        portfolioValue={resolveAccountPortfolioValue(
          account.walletId,
          account.accountId,
          currentNetwork,
          portfolioValues,
          zcashBalances,
          zecPrice
        )}
        balancesHidden={balancesHidden}
      />
    )
  }

  function renderSpecialAccount(account: AccountListItem) {
    if (account.nativeAccount) return renderNativeAccount(account.nativeAccount)
    const wallet = wallets.find(w => w.id === account.walletId)
    if (!wallet) return null
    const accountData = wallet.accounts.find(a => a.id === account.id)
    if (!accountData) return null
    return (
      <AccountItem
        key={accountListKey(account.walletId, account.id)}
        account={accountData}
        wallet={wallet}
        networks={catalogNetworksByAccount.get(accountListKey(wallet.id, account.id)) ?? []}
        onSelect={handleAccountSelect}
        onRenameAccount={name => handleAccountRename(wallet.id, account.id, name)}
        onAddAccount={
          hasAccountMenuAddAction(wallet, walletAddAccountActions.get(wallet.id))
            ? () => handleAddAccount(walletAddAccountActions.get(wallet.id))
            : undefined
        }
        addingAccount={addingWalletId === wallet.id}
        portfolioValue={resolveAccountPortfolioValue(
          wallet.id,
          account.id,
          currentNetwork,
          portfolioValues,
          zcashBalances,
          zecPrice
        )}
        balancesHidden={balancesHidden}
      />
    )
  }

  return (
    <div className="page-container">
      <header className="relative flex h-14 shrink-0 items-center justify-center px-4">
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={() => replace('/')}
          className="wallet-interactive absolute left-4 flex size-6 items-center justify-center rounded-md text-foreground hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
        >
          <Icon icon="lucide:x" width={20} height={20} />
        </button>
        <h1 className="text-lg font-medium leading-[23px]">{t('portfolio.accounts')}</h1>
      </header>

      <div className="page-content min-h-0 !px-0 !pt-2">
        <div>
          <div>
            {loading ? (
              <ListSkeleton rows={4} label={t('account.loadingWallets')} card />
            ) : wallets.length === 0 && nativeAccounts.length === 0 ? (
              catalogError ? (
                <InlineError
                  message={t('account.loadFailed')}
                  onRetry={() => void loadCatalog()}
                  retrying={networksLoading}
                  className="mb-4"
                />
              ) : (
                <div className="text-center py-8 text-muted">{t('account.noWallets')}</div>
              )
            ) : (
              <>
                {pinnedAccounts.length > 0 && (
                  <div>
                    <div className="px-5 py-3">
                      <span className="text-xs font-medium text-muted">{t('account.pinned')}</span>
                    </div>
                    <div>{pinnedAccounts.map(renderSpecialAccount)}</div>
                  </div>
                )}

                {regularEntries.map(entry => (
                  <section
                    key={entry.id}
                    aria-label={t('account.walletGroup', { name: entry.displayName })}
                    className="border-b border-white/10"
                  >
                    <div className="flex h-11 min-w-0 items-center gap-2 pl-5 pr-3 pt-3">
                      {(entry.hardwareVendor === 'ledger' ||
                        entry.hardwareVendor === 'keystone') && (
                        <span
                          className="shrink-0"
                          aria-label={t('account.hardwareWallet', {
                            vendor: entry.hardwareVendor === 'ledger' ? 'Ledger' : 'Keystone'
                          })}
                        >
                          <HardwareWalletLogo vendor={entry.hardwareVendor} />
                        </span>
                      )}
                      {entry.walletId ? (
                        <InlineEditableName
                          value={entry.displayName}
                          kind="wallet"
                          onSave={name => handleWalletRename(entry.walletId!, name)}
                          className="min-w-0 flex-1 text-xs font-normal text-muted"
                        />
                      ) : (
                        <span className="min-w-0 flex-1 truncate text-xs text-muted">
                          {entry.displayName}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={
                          collapsedGroups[entry.id]
                            ? t('account.expand', { name: entry.displayName })
                            : t('account.collapse', { name: entry.displayName })
                        }
                        aria-expanded={!collapsedGroups[entry.id]}
                        onClick={() =>
                          setCollapsedGroups(state => ({ ...state, [entry.id]: !state[entry.id] }))
                        }
                        className="wallet-interactive flex size-6 shrink-0 items-center justify-center rounded-md text-foreground hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                      >
                        <Icon
                          icon={
                            collapsedGroups[entry.id] ? 'lucide:chevron-down' : 'lucide:chevron-up'
                          }
                          width={16}
                          height={16}
                        />
                      </button>
                    </div>
                    {!collapsedGroups[entry.id] &&
                      entry.accounts.map(item => {
                        if (item.kind === 'native') return renderNativeAccount(item.account)
                        const { wallet, account } = item
                        return (
                          <AccountItem
                            key={accountListKey(wallet.id, account.id)}
                            account={account}
                            wallet={wallet}
                            networks={
                              catalogNetworksByAccount.get(accountListKey(wallet.id, account.id)) ??
                              []
                            }
                            onSelect={handleAccountSelect}
                            onRenameAccount={name =>
                              handleAccountRename(wallet.id, account.id, name)
                            }
                            portfolioValue={resolveAccountPortfolioValue(
                              wallet.id,
                              account.id,
                              currentNetwork,
                              portfolioValues,
                              zcashBalances,
                              zecPrice
                            )}
                            balancesHidden={balancesHidden}
                          />
                        )
                      })}
                    {!collapsedGroups[entry.id] && entry.addAccount && entry.walletId && (
                      <Button
                        onClick={() => handleAddAccount(entry.addAccount)}
                        disabled={addingWalletId === entry.walletId}
                        variant="ghost"
                        className="h-[68px] w-full justify-start gap-2.5 rounded-none px-5 pb-[10px] pt-0 text-sm font-normal leading-[18px] text-foreground hover:bg-wallet-surface"
                      >
                        <span className="flex size-[30px] items-center justify-center rounded-md bg-wallet-selected text-foreground">
                          <Icon
                            icon={
                              addingWalletId === entry.walletId ? 'lucide:loader-2' : 'lucide:plus'
                            }
                            width={14}
                            height={14}
                            className={
                              addingWalletId === entry.walletId ? 'animate-spin' : undefined
                            }
                          />
                        </span>
                        {addingWalletId === entry.walletId
                          ? t('account.adding')
                          : t('account.addAccount')}
                      </Button>
                    )}
                    {!collapsedGroups[entry.id] && entry.kind === 'private-key' && (
                      <Button
                        variant="ghost"
                        className="h-[68px] w-full justify-start gap-2.5 rounded-none px-5 pb-[10px] pt-0 text-sm font-normal leading-[18px] text-foreground hover:bg-wallet-surface"
                        onClick={() => navigate('/import-private-key')}
                      >
                        <span className="flex size-[30px] items-center justify-center rounded-md bg-wallet-selected">
                          <Icon icon="lucide:plus" width={14} height={14} />
                        </span>
                        {t('account.importPrivateKeyMenu')}
                      </Button>
                    )}
                  </section>
                ))}

                {hiddenAccounts.length > 0 && (
                  <div>
                    <div className="px-5 py-3">
                      <span className="text-sm font-medium text-muted">
                        {t('account.hidden', { count: hiddenAccounts.length })}
                      </span>
                    </div>
                    <div>{hiddenAccounts.map(renderSpecialAccount)}</div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="page-footer bg-background !px-4">
        <Button onClick={handleAddWallet} size="wallet" className="w-full text-background">
          <Icon icon="lucide:plus" width={16} height={16} />
          {t('account.addWalletButton')}
        </Button>
      </div>
    </div>
  )
}

function AccountRow({
  name,
  networks,
  active,
  removing = false,
  onSelect,
  onRename,
  portfolioValue,
  balancesHidden,
  className,
  children
}: {
  name: string
  networks: readonly AccountNetworkView[]
  active: boolean
  removing?: boolean
  onSelect: () => void
  onRename: (name: string) => Promise<void>
  portfolioValue: AccountPortfolioValueSnapshot | null
  balancesHidden: boolean
  className: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const [editingName, setEditingName] = useState(false)
  const selectionStartedWhileEditing = useRef(false)

  return (
    <div className="relative">
      <div
        className={cn(
          'relative flex w-full flex-col justify-center pl-5 pr-3 py-2',
          className,
          active && 'bg-wallet-surface'
        )}
      >
        <button
          type="button"
          aria-label={t('portfolio.switchAccount', { name })}
          aria-current={active ? 'true' : undefined}
          className="wallet-interactive absolute inset-0 z-0 enabled:hover:bg-wallet-surface enabled:active:bg-wallet-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed"
          disabled={removing}
          onPointerDown={() => {
            selectionStartedWhileEditing.current = editingName
          }}
          onClick={() => {
            if (selectionStartedWhileEditing.current || editingName) {
              selectionStartedWhileEditing.current = false
              return
            }
            onSelect()
          }}
        />
        <div className="pointer-events-none relative z-10 flex w-full min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1 text-left">
            <div className="flex min-w-0 items-center gap-1.5">
              <InlineEditableName
                value={name}
                kind="account"
                onSave={onRename}
                onEditingChange={setEditingName}
                disabled={removing}
                className="text-base font-medium leading-[21px]"
                endContent={<AccountChainIcons networks={networks} />}
              />
            </div>
            {removing ? (
              <Icon
                icon="lucide:loader-2"
                className="animate-spin text-primary"
                width={14}
                height={14}
              />
            ) : (
              <AccountTotalValue snapshot={portfolioValue} hidden={balancesHidden} />
            )}
          </div>
          <div className="pointer-events-auto flex shrink-0 items-center gap-1">
            <SelectedAccountIndicator selected={active} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('account.actions', { name })}
                  onClick={event => event.stopPropagation()}
                  disabled={removing}
                  className="size-6 text-muted"
                >
                  <Icon icon="lucide:ellipsis" width={16} height={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {children}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </div>
  )
}

function LedgerNetworksMenuItem({ walletId, accountId }: { walletId: string; accountId: string }) {
  const { t } = useTranslation()
  return (
    <DropdownMenuItem
      onClick={event => {
        event.stopPropagation()
        openHardwareConnectTab('ledger', { walletId, accountId })
      }}
    >
      <Icon icon="lucide:network" className="mr-2 h-4 w-4" />
      {t('account.addNetworks')}
    </DropdownMenuItem>
  )
}

function AccountMenuItems({
  target,
  ledger = false
}: {
  target: AccountPreferenceTarget
  ledger?: boolean
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const walletId = target.walletId
  const accountId = target.kind === 'retained' ? target.account.id : target.accountId
  const query = new URLSearchParams({ walletId, accountId })
  return (
    <>
      <DropdownMenuItem onSelect={() => navigate(`/account-detail?${query}`)}>
        <Icon icon="lucide:wallet" className="mr-2 h-4 w-4" />
        {t('portfolio.accountDetails')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => navigate(`/addresses-list?${query}`)}>
        <Icon icon={ledger ? 'lucide:qr-code' : 'lucide:scan-qr-code'} className="mr-2 h-4 w-4" />
        {t('account.addresses')}
      </DropdownMenuItem>
      {ledger && <LedgerNetworksMenuItem walletId={walletId} accountId={accountId} />}
      <AccountPreferenceItems target={target} />
    </>
  )
}

function NativeAccountItem({
  account,
  removing,
  onSelect,
  onRename,
  onRemove,
  portfolioValue,
  balancesHidden
}: {
  account: AccountNetworksView
  removing: boolean
  onSelect: (target: AccountSwitchTarget) => void
  onRename: (name: string) => Promise<void>
  onRemove: (account: AccountNetworksView) => void
  portfolioValue: AccountPortfolioValueSnapshot | null
  balancesHidden: boolean
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const isPrivateKey = account.walletSource.kind === 'private-key'
  const hasNear = account.networks.some(network => network.chain.family === 'near')
  const isLedger =
    account.walletSource.kind === 'hardware' && account.walletSource.hardware.vendor === 'ledger'
  return (
    <AccountRow
      name={account.accountDisplayName}
      networks={account.networks}
      active={account.active}
      removing={removing}
      onSelect={() =>
        onSelect({
          accountId: account.accountId,
          walletId: account.walletId,
          name: account.accountDisplayName
        })
      }
      onRename={onRename}
      portfolioValue={portfolioValue}
      balancesHidden={balancesHidden}
      className={isPrivateKey ? 'min-h-[60px]' : 'min-h-[67px]'}
    >
      {isPrivateKey ? (
        <AccountMenuItems
          target={{ kind: 'private-key', walletId: account.walletId, accountId: account.accountId }}
        />
      ) : (
        <>
          <DropdownMenuItem
            onSelect={() =>
              navigate(
                `/addresses-list?${new URLSearchParams({ walletId: account.walletId, accountId: account.accountId })}`
              )
            }
          >
            <Icon icon="lucide:qr-code" className="mr-2 h-4 w-4" />
            {t('account.addresses')}
          </DropdownMenuItem>
          {isLedger && (
            <LedgerNetworksMenuItem walletId={account.walletId} accountId={account.accountId} />
          )}
          <DropdownMenuItem
            className="text-danger focus:text-danger"
            onSelect={() => onRemove(account)}
          >
            <Icon icon="lucide:trash-2" className="mr-2 h-4 w-4" />
            {t('account.removeWallet')}
          </DropdownMenuItem>
        </>
      )}
      {(isPrivateKey || hasNear) && (
        <DropdownMenuItem
          onSelect={() =>
            navigate(
              `/export-private-key?${new URLSearchParams({
                walletId: account.walletId,
                accountId: account.accountId
              })}`
            )
          }
        >
          <Icon icon="lucide:key-round" className="mr-2 h-4 w-4" />
          {hasNear ? 'Private Key' : 'Export private key'}
        </DropdownMenuItem>
      )}
    </AccountRow>
  )
}

function AccountItem({
  account,
  wallet,
  networks,
  onSelect,
  onAddAccount,
  onRenameAccount,
  addingAccount = false,
  portfolioValue,
  balancesHidden
}: {
  account: AccountData
  wallet: WalletItem
  networks: readonly AccountNetworkView[]
  onSelect: (target: AccountSwitchTarget) => void
  onAddAccount?: () => void
  onRenameAccount: (name: string) => Promise<void>
  addingAccount?: boolean
  portfolioValue: AccountPortfolioValueSnapshot | null
  balancesHidden: boolean
}) {
  const { t } = useTranslation()
  const { currentWalletId, getCurrentAccount, accountDisplayNames } = useWalletStore()
  const currentAccount = getCurrentAccount()

  const displayName = getAccountDisplayName(
    wallet.id,
    account.id,
    account.name,
    accountDisplayNames
  )

  const isActiveAccount = currentWalletId === wallet.id && currentAccount?.id === account.id

  return (
    <AccountRow
      name={displayName}
      networks={networks}
      active={isActiveAccount}
      onSelect={() => onSelect({ accountId: account.id, walletId: wallet.id, name: displayName })}
      onRename={onRenameAccount}
      portfolioValue={portfolioValue}
      balancesHidden={balancesHidden}
      className="min-h-[60px]"
    >
      <AccountMenuItems
        target={{ kind: 'retained', walletId: wallet.id, account }}
        ledger={wallet.keySource === 'ledger'}
      />
      {onAddAccount && (
        <DropdownMenuItem
          disabled={addingAccount}
          onClick={e => {
            e.stopPropagation()
            onAddAccount()
          }}
        >
          <Icon icon="lucide:plus" className="mr-2 h-4 w-4" />
          {t('account.addAccountMenu')}
        </DropdownMenuItem>
      )}
    </AccountRow>
  )
}
