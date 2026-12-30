import { useTranslation } from '@/i18n'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { WalletBackupVerification } from '@/core/wallet/secret-phrase-backup'
import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Icon } from '@iconify/react'
import { PageHeader } from '../../components/common/PageHeader'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog'
import { Input } from '../../components/ui/input'
import { Button } from '../../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../components/ui/dropdown-menu'
import { RemoveWalletContent } from '../../components/account/RemoveWalletContent'
import { useNavigate } from '../../provider/Router'
import { useDialog } from '../../hooks/useDialog'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { getAccountDisplayName } from '@/lib/format'
import { openHardwareConnectTab } from '@/lib/hardware-tab'
import { toast } from '@/store/toast-store'
import { useResyncZcash } from '../../hooks/useResyncZcash'
import { accountNetworksClient } from '../../services/account-networks-client'
import { zcashSettingsPath } from '../../services/account-network-presentation'
import {
  isAccountNetworkEnabled,
  supportsZcashViewingKeyExport
} from '@/core/wallet/account-network-selection'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { AccountAvatar } from '../../components/account/AccountAvatar'
import { useActiveAccountNetworks } from '../../hooks/useActiveAccountNetworks'
import {
  catalogAccountDisplayName,
  importedAccountPreferenceKeys
} from '../../services/account-list-model'
import { nativeHardwareWalletClient } from '../../services/native-hardware-wallet-client'
import { AccountPreferenceItems } from '../../components/account/AccountPreferenceItems'
import { useSettingsStore } from '@/store/settings-store'
import type { AccountData, WalletItem } from '@/types'
import type { AccountNetworksView } from '../../services/account-networks-client'

type AccountRemovalPhase = 'idle' | 'confirming' | 'removing'
type RetainedAccount = { wallet: WalletItem; account: AccountData }

function AccountProfile({ walletId, name }: { walletId: string; name: string }) {
  return (
    <div className="flex flex-col items-center pb-[21px] pt-[11px]">
      <AccountAvatar
        walletId={walletId}
        width={74}
        height={74}
        className="size-[74px] rounded-full object-cover ring-2 ring-wallet-selected"
      />
      <h2 className="mt-[14px] max-w-[300px] truncate text-lg font-normal leading-[23px]">
        {name}
      </h2>
    </div>
  )
}

function AccountAddressLink({ walletId, accountId }: { walletId: string; accountId: string }) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  return (
    <button
      type="button"
      className="flex h-[61px] w-full items-center gap-[17px] px-[27px] text-left transition-colors hover:bg-wallet-surface"
      onClick={() => navigate(`/addresses-list?${new URLSearchParams({ walletId, accountId })}`)}
    >
      <Icon icon="lucide:layers-3" width={20} height={20} className="shrink-0 text-muted" />
      <span className="flex-1 text-lg leading-[23px]">{t('portfolio.address')}</span>
      <Icon icon="lucide:chevron-right" width={16} height={16} className="text-muted" />
    </button>
  )
}

function CatalogAccountDetail({
  walletId,
  accountId,
  removal,
  onRemovalChange
}: {
  walletId: string | null
  accountId: string | null
  removal: AccountRemovalPhase
  onRemovalChange: (phase: AccountRemovalPhase) => void
}) {
  const { t } = useTranslation()
  const { catalog, publicCatalog, loading, refresh } = useActiveAccountNetworks()
  const names = useWalletStore(state => state.accountDisplayNames)
  const liveAccount = (catalog ?? publicCatalog)?.accounts.find(
    entry => entry.walletId === walletId && entry.accountId === accountId
  )
  const catalogAccountRef = useRef<AccountNetworksView | undefined>(undefined)
  if (liveAccount) catalogAccountRef.current = liveAccount
  const catalogSnapshot = catalogAccountRef.current
  const account =
    liveAccount ??
    (removal === 'removing' &&
    catalogSnapshot?.walletId === walletId &&
    catalogSnapshot.accountId === accountId
      ? catalogSnapshot
      : undefined)
  if (account?.walletSource.kind === 'private-key' || account?.walletSource.kind === 'hardware') {
    return (
      <AccountDetails
        walletId={account.walletId}
        accountId={account.accountId}
        accountName={catalogAccountDisplayName(account, names)}
        catalogAccount={account}
        refresh={refresh}
        removal={removal}
        onRemovalChange={onRemovalChange}
      />
    )
  }
  return (
    <div className="page-container">
      <PageHeader title={t('account.detailsTitle')} showBack />
      {account ? (
        <div className="page-content min-h-0 !px-0 !pt-4">
          <AccountProfile
            walletId={account.walletId}
            name={catalogAccountDisplayName(account, names)}
          />
          <AccountAddressLink walletId={account.walletId} accountId={account.accountId} />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-5" role="status">
          <p className="text-center text-muted">
            {loading ? t('common.loading') : t('portfolio.noAccount')}
          </p>
        </div>
      )}
    </div>
  )
}

export function AccountDetail() {
  const [searchParams] = useSearchParams()
  const accountId = searchParams.get('accountId')
  const walletId = searchParams.get('walletId')
  const { accountDisplayNames, wallets } = useWalletStore()
  const [removal, setRemoval] = useState<AccountRemovalPhase>('idle')
  const retainedRef = useRef<RetainedAccount | null>(null)
  const wallet = wallets.find(item => item.id === walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)
  if (wallet && account) retainedRef.current = { wallet, account }
  const retainedSnapshot = retainedRef.current
  const retained =
    wallet && account
      ? { wallet, account }
      : removal === 'removing' &&
          retainedSnapshot?.wallet.id === walletId &&
          retainedSnapshot.account.id === accountId
        ? retainedSnapshot
        : null
  if (!retained) {
    return (
      <CatalogAccountDetail
        walletId={walletId}
        accountId={accountId}
        removal={removal}
        onRemovalChange={setRemoval}
      />
    )
  }
  return (
    <AccountDetails
      walletId={retained.wallet.id}
      accountId={retained.account.id}
      accountName={getAccountDisplayName(
        retained.wallet.id,
        retained.account.id,
        retained.account.name,
        accountDisplayNames
      )}
      retained={retained}
      removal={removal}
      onRemovalChange={setRemoval}
    />
  )
}

function AccountDetails({
  walletId,
  accountId,
  accountName,
  refresh = rehydrateWalletStore,
  retained,
  catalogAccount,
  removal,
  onRemovalChange
}: {
  walletId: string
  accountId: string
  accountName: string
  refresh?: () => Promise<void>
  retained?: RetainedAccount
  catalogAccount?: AccountNetworksView
  removal: AccountRemovalPhase
  onRemovalChange: (phase: AccountRemovalPhase) => void
}) {
  const { t } = useTranslation()
  const { navigate, replace } = useNavigate()
  const { alert } = useDialog()
  const { currentWalletId, currentAccountId } = useWalletStore()
  const openResyncZcash = useResyncZcash()
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [removeWalletOpen, setRemoveWalletOpen] = useState(false)
  const [removesLastWallet, setRemovesLastWallet] = useState(false)
  const [walletRemovalAccountIds, setWalletRemovalAccountIds] = useState<readonly string[] | null>(
    null
  )
  const [removeConfirm, setRemoveConfirm] = useState<{
    title: string
    message: string
    catalogAccountIds: readonly string[]
    removesWallet: boolean
  } | null>(null)
  const removing = removal === 'removing'
  const removalInFlight = useRef(false)

  const wallet = retained?.wallet
  const account = retained?.account
  const query = new URLSearchParams({ walletId, accountId })
  const catalogHardware =
    catalogAccount?.walletSource.kind === 'hardware' ? catalogAccount.walletSource.hardware : null
  const isHardwareWallet = isZcashHardwareKeySource(wallet?.keySource) || catalogHardware != null
  const hardwareVendor =
    wallet?.keySource === 'ledger' || wallet?.keySource === 'keystone'
      ? wallet.keySource
      : (catalogHardware?.vendor ?? null)
  const isLedgerWallet = hardwareVendor === 'ledger'
  const isCurrentAccount = walletId === currentWalletId && accountId === currentAccountId
  const zcashEnabled = account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')
  const showPrivateKey = !isHardwareWallet
  const derivationIndex = account?.derivationIndex ?? catalogAccount?.accountIndex

  const menuItems = [
    zcashEnabled
      ? {
          label: t('portfolio.zcashSettings'),
          icon: 'lucide:settings',
          action: () => navigate(zcashSettingsPath(walletId, accountId))
        }
      : null,
    isLedgerWallet
      ? {
          label: t('account.addNetworks'),
          icon: 'lucide:hard-drive',
          action: () =>
            openHardwareConnectTab('ledger', { walletId: walletId, accountId: accountId })
        }
      : wallet && !isHardwareWallet && wallet.keySource !== 'private-key'
        ? {
            label: t('settings.networks'),
            icon: 'lucide:network',
            action: () => navigate(`/account-networks?${query}`)
          }
        : null,
    wallet && account && supportsZcashViewingKeyExport(wallet, account, DEFAULT_NETWORK)
      ? {
          label: t('account.exportViewingKey'),
          icon: 'lucide:key-round',
          action: () => navigate(`/export-viewing-key?${query}`)
        }
      : null,
    isHardwareWallet
      ? {
          label: t('account.walletType'),
          icon: 'lucide:hard-drive',
          value: t('account.hardwareType', {
            vendor: hardwareVendor === 'ledger' ? 'Ledger' : 'Keystone'
          })
        }
      : wallet && wallet.keySource !== 'private-key'
        ? {
            label: t('account.seedPhrase'),
            icon: 'lucide:panel-left',
            action: () => navigate(`/view-seed-phrase?${query}`)
          }
        : null,
    showPrivateKey
      ? {
          label: t('account.privateKeyMenu'),
          icon: 'lucide:key-round',
          action: () => navigate(`/export-private-key?${query}`)
        }
      : null
  ].filter(item => item !== null)

  async function finishAccountRemoval(): Promise<void> {
    await rehydrateWalletStore()
    const hasRetainedWallet = useWalletStore.getState().wallets.length > 0
    const native = hasRetainedWallet ? false : await accountNetworksClient.hasWallet()
    if (!hasRetainedWallet && !native) replace('/onboarding')
    else replace('/account-list')
  }

  function accountStillInStore(): boolean {
    return Boolean(
      useWalletStore
        .getState()
        .wallets.find(item => item.id === walletId)
        ?.accounts.some(item => item.id === accountId)
    )
  }

  async function leaveFailedRemoval(error: unknown, showAlert: boolean): Promise<void> {
    removalInFlight.current = false
    onRemovalChange('idle')
    setRemoveConfirm(null)
    setRemoveWalletOpen(false)
    await refresh().catch(() => undefined)
    if (showAlert) {
      await alert({
        title: t('account.removeAccountFailed'),
        message: error instanceof Error ? error.message : t('account.accountNotRemoved')
      })
    }
    if (retained && !accountStillInStore()) replace('/account-list')
  }

  function clearCatalogAccountPreferences(accountIds: readonly string[]) {
    const settings = useSettingsStore.getState()
    for (const catalogAccountId of accountIds) {
      const keys = importedAccountPreferenceKeys(walletId, catalogAccountId)
      for (const key of Object.values(keys)) {
        if (settings.importedAccountPreferences[key])
          settings.setImportedAccountPreference(key, false)
      }
    }
  }

  async function removeAccount() {
    const removesWallet = !wallet || wallet.accounts.length === 1
    let accountIds: readonly string[] | null = null
    let catalogWalletName = catalogAccount?.walletDisplayName ?? accountName
    let catalogRemovesLastWallet = false
    if (removesWallet) {
      try {
        const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
        const currentCatalogAccount = catalog?.accounts.find(
          item => item.walletId === walletId && item.accountId === accountId
        )
        const walletCatalogAccountIds = (catalog?.accounts ?? [])
          .filter(item => item.walletId === walletId)
          .map(item => item.accountId)
        if (!catalog || !currentCatalogAccount || walletCatalogAccountIds.length === 0) {
          throw new Error(t('account.inventoryUnavailable'))
        }
        catalogWalletName = currentCatalogAccount.walletDisplayName
        catalogRemovesLastWallet = !catalog.accounts.some(item => item.walletId !== walletId)
        if (!walletCatalogAccountIds.some(id => id === accountId)) {
          throw new Error(t('account.inventoryUnavailable'))
        }
        accountIds = Object.freeze(walletCatalogAccountIds)
      } catch (error) {
        await refresh().catch(() => undefined)
        await alert({
          title: t('account.removeWalletFailed'),
          message: error instanceof Error ? error.message : t('account.inventoryUnavailable')
        })
        return
      }
      if (!accountIds) return
      if (wallet && !isHardwareWallet) {
        setRemovesLastWallet(catalogRemovesLastWallet)
        setWalletRemovalAccountIds(accountIds)
        setRemoveWalletOpen(true)
        return
      }
    }
    const catalogHardwareRemoval = !wallet && isHardwareWallet
    const removalName = isLedgerWallet
      ? accountName
      : catalogHardwareRemoval
        ? catalogWalletName
        : accountName
    const lastWalletNotice = catalogRemovesLastWallet
      ? ` ${t('account.removeLastWalletNotice')}`
      : ''
    setRemoveConfirm({
      title: removesWallet ? t('account.removeWallet') : t('account.removeAccount'),
      message: wallet
        ? removesWallet
          ? `${t('account.removeHardwareWarning', {
              name: isLedgerWallet ? accountName : wallet.name
            })}${lastWalletNotice}`
          : t('account.removeAccountWarning', { name: accountName })
        : catalogHardwareRemoval
          ? `${t('account.removeHardwareWarning', { name: removalName })}${lastWalletNotice}`
          : `${t('account.removeImportedWarning', { name: accountName })}${lastWalletNotice}`,
      catalogAccountIds: accountIds ?? [accountId],
      removesWallet
    })
    onRemovalChange('confirming')
  }

  async function executeConfirmedRemoval() {
    if (!removeConfirm || removing || removalInFlight.current) return
    const catalogAccountIds = removeConfirm.catalogAccountIds
    removalInFlight.current = true
    onRemovalChange('removing')
    try {
      if (removeConfirm.removesWallet) {
        await nativeHardwareWalletClient.removeWallet(walletId, catalogAccountIds)
      } else {
        if (derivationIndex === undefined) throw new Error(t('account.inventoryUnavailable'))
        await zcashWalletRuntimeClient.removeAccount(walletId, accountId, derivationIndex)
      }
      if (!wallet || removeConfirm.removesWallet) clearCatalogAccountPreferences(catalogAccountIds)
      await finishAccountRemoval()
    } catch (error) {
      await leaveFailedRemoval(error, true)
    }
  }

  async function removeVerifiedWallet(verification: WalletBackupVerification) {
    if (!walletRemovalAccountIds || removalInFlight.current) return
    removalInFlight.current = true
    onRemovalChange('removing')
    try {
      await nativeHardwareWalletClient.removeWallet(walletId, walletRemovalAccountIds, verification)
      clearCatalogAccountPreferences(walletRemovalAccountIds)
      await finishAccountRemoval()
    } catch (error) {
      await leaveFailedRemoval(error, false)
      throw error
    }
  }

  return (
    <div className="page-container">
      <PageHeader
        title={t('account.detailsTitle')}
        showBack
        rightContent={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('account.moreActions')}
                className="flex size-7 items-center justify-center text-muted hover:text-foreground"
              >
                <Icon icon="lucide:ellipsis" width={18} height={18} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <AccountPreferenceItems
                target={
                  account
                    ? { kind: 'retained', walletId, account }
                    : { kind: 'catalog', walletId, accountId }
                }
              />
              {isCurrentAccount && zcashEnabled && (
                <DropdownMenuItem
                  onSelect={() => openResyncZcash(walletId, accountId, account.birthdayHeight || 0)}
                >
                  <Icon icon="lucide:refresh-cw" width={16} height={16} />
                  <span className="ml-2">{t('account.resyncZcash')}</span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      <div className="page-content min-h-0 !px-0 !pt-4">
        <AccountProfile walletId={walletId} name={accountName} />

        <div>
          <button
            type="button"
            className="flex h-[61px] w-full items-center gap-[17px] px-[27px] text-left transition-colors hover:bg-card"
            onClick={() => {
              setRenameDraft(accountName)
              setRenameOpen(true)
            }}
          >
            <Icon
              icon="lucide:pencil-line"
              width={20}
              height={20}
              className="shrink-0 text-muted"
            />
            <span className="flex-1 text-lg leading-[23px]">{t('common.rename')}</span>
            <Icon icon="lucide:chevron-right" width={16} height={16} className="text-muted" />
          </button>
          <AccountAddressLink walletId={walletId} accountId={accountId} />
          {menuItems.map(item => {
            const rowClassName =
              'flex h-[61px] w-full items-center px-[27px] text-left transition-colors ' +
              (item.action ? 'hover:bg-wallet-surface cursor-pointer' : '')

            const content = (
              <div className="flex w-full items-center gap-[17px]">
                <Icon icon={item.icon} width={20} height={20} className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 text-lg leading-[23px] text-foreground">
                  {item.label}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {item.value && <span className="text-sm text-muted">{item.value}</span>}
                  {item.action && (
                    <div className="text-muted">
                      <Icon icon="lucide:chevron-right" width={16} height={16} />
                    </div>
                  )}
                </div>
              </div>
            )

            if (item.action) {
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={item.action}
                  className={rowClassName}
                >
                  {content}
                </button>
              )
            }

            return (
              <div key={item.label} className={rowClassName}>
                {content}
              </div>
            )
          })}
        </div>

        <button
          type="button"
          onClick={removeAccount}
          className="flex h-[61px] w-full items-center gap-[17px] px-[27px] text-left text-lg text-danger transition-colors hover:bg-wallet-surface"
        >
          <span className="flex size-5 shrink-0 items-center justify-center">
            <Icon icon="lucide:trash-2" width={16} height={16} />
          </span>
          <span className="text-lg leading-[23px]">{t('account.deleteAccount')}</span>
        </button>
      </div>
      {wallet && (
        <Dialog
          open={removeWalletOpen}
          onOpenChange={open => {
            if (removing || removalInFlight.current) return
            setRemoveWalletOpen(open)
            if (!open) {
              setWalletRemovalAccountIds(null)
              setRemovesLastWallet(false)
            }
          }}
        >
          <DialogContent position="bottom" closeDisabled={removing}>
            <DialogHeader>
              <DialogTitle>{t('account.removeWallet')}</DialogTitle>
              <DialogDescription className="sr-only">{t('account.verifyPhrase')}</DialogDescription>
            </DialogHeader>
            <RemoveWalletContent
              walletId={walletId}
              accountId={accountId}
              removesLastWallet={removesLastWallet}
              onRemove={removeVerifiedWallet}
              onCancel={() => {
                setRemoveWalletOpen(false)
                setWalletRemovalAccountIds(null)
                setRemovesLastWallet(false)
              }}
              onViewBackup={() =>
                navigate(`/view-seed-phrase?walletId=${encodeURIComponent(walletId)}`)
              }
              onBusyChange={busy => {
                if (busy) {
                  onRemovalChange('removing')
                  return
                }
                if (!removalInFlight.current) onRemovalChange('idle')
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {removeConfirm && (
        <Dialog
          open={removal === 'confirming' || removing}
          onOpenChange={open => {
            if (removing || removalInFlight.current || open) return
            setRemoveConfirm(null)
            onRemovalChange('idle')
          }}
        >
          <DialogContent position="bottom" showCloseButton={false} closeDisabled={removing}>
            <DialogHeader>
              <DialogTitle>{removeConfirm.title}</DialogTitle>
              <DialogDescription className="text-foreground/80 text-sm">
                {removeConfirm.message}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="mt-2">
              <Button
                variant="outline"
                disabled={removing}
                onClick={() => {
                  setRemoveConfirm(null)
                  onRemovalChange('idle')
                }}
              >
                {t('common.cancel')}
              </Button>
              <Button
                className="bg-danger hover:bg-danger/90 text-white"
                isLoading={removing}
                onClick={() => void executeConfirmedRemoval()}
              >
                {t('common.remove')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent position="bottom" className="gap-4 p-5">
          <DialogHeader>
            <DialogTitle>{t('account.renameAccount')}</DialogTitle>
          </DialogHeader>
          <Input
            aria-label={t('onboarding.accountName')}
            value={renameDraft}
            maxLength={128}
            onChange={event => setRenameDraft(event.target.value)}
          />
          <DialogFooter>
            <Button
              disabled={!renameDraft.trim()}
              isLoading={renaming}
              onClick={async () => {
                setRenaming(true)
                try {
                  await zcashWalletRuntimeClient.renameAccount(
                    walletId,
                    accountId,
                    renameDraft.trim()
                  )
                  setRenameOpen(false)
                } catch (error) {
                  toast.error(
                    error instanceof Error ? error.message : t('account.renameAccountFailed')
                  )
                } finally {
                  setRenaming(false)
                }
              }}
            >
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
