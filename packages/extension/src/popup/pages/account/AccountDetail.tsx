import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { useState } from 'react'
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
import { useWalletStore } from '@/store/wallet-store'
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
  const { navigate } = useNavigate()
  return (
    <button
      type="button"
      className="flex h-[61px] w-full items-center gap-[17px] px-[27px] text-left transition-colors hover:bg-wallet-surface"
      onClick={() => navigate(`/addresses-list?${new URLSearchParams({ walletId, accountId })}`)}
    >
      <Icon icon="lucide:layers-3" width={20} height={20} className="shrink-0 text-muted" />
      <span className="flex-1 text-lg leading-[23px]">Address</span>
      <Icon icon="lucide:chevron-right" width={16} height={16} className="text-muted" />
    </button>
  )
}

function CatalogAccountDetail({
  walletId,
  accountId
}: {
  walletId: string | null
  accountId: string | null
}) {
  const { catalog, publicCatalog, loading } = useActiveAccountNetworks()
  const names = useWalletStore(state => state.accountDisplayNames)
  const account = (catalog ?? publicCatalog)?.accounts.find(
    entry => entry.walletId === walletId && entry.accountId === accountId
  )
  if (account?.walletSource.kind === 'private-key') {
    return (
      <AccountDetails
        walletId={account.walletId}
        accountId={account.accountId}
        accountName={catalogAccountDisplayName(account, names)}
      />
    )
  }
  return (
    <div className="page-container">
      <PageHeader title="Account Details" showBack />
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
          <p className="text-center text-muted">{loading ? 'Loading…' : 'No account available'}</p>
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
  const wallet = wallets.find(item => item.id === walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)
  if (!account || !wallet) {
    return <CatalogAccountDetail walletId={walletId} accountId={accountId} />
  }
  return (
    <AccountDetails
      walletId={wallet.id}
      accountId={account.id}
      accountName={getAccountDisplayName(wallet.id, account.id, account.name, accountDisplayNames)}
      retained={{ wallet, account }}
    />
  )
}

function AccountDetails({
  walletId,
  accountId,
  accountName,
  retained
}: {
  walletId: string
  accountId: string
  accountName: string
  retained?: { wallet: WalletItem; account: AccountData }
}) {
  const { navigate, goBack } = useNavigate()
  const { alert, confirm } = useDialog()
  const { currentWalletId, currentAccountId } = useWalletStore()
  const openResyncZcash = useResyncZcash()
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [removeWalletOpen, setRemoveWalletOpen] = useState(false)

  const wallet = retained?.wallet
  const account = retained?.account
  const query = new URLSearchParams({ walletId, accountId })
  const isHardwareWallet = isZcashHardwareKeySource(wallet?.keySource)
  const isCurrentAccount = walletId === currentWalletId && accountId === currentAccountId
  const zcashEnabled = account && isAccountNetworkEnabled(account, DEFAULT_NETWORK, 'zcash')

  const menuItems = [
    zcashEnabled
      ? {
          label: 'Zcash settings',
          icon: 'lucide:settings',
          action: () => navigate(zcashSettingsPath(walletId, accountId))
        }
      : null,
    wallet?.keySource === 'ledger'
      ? {
          label: 'Add networks',
          icon: 'lucide:hard-drive',
          action: () =>
            openHardwareConnectTab('ledger', { walletId: walletId, accountId: accountId })
        }
      : wallet && !isHardwareWallet && wallet.keySource !== 'private-key'
        ? {
            label: 'Networks',
            icon: 'lucide:network',
            action: () => navigate(`/account-networks?${query}`)
          }
        : null,
    wallet && account && supportsZcashViewingKeyExport(wallet, account, DEFAULT_NETWORK)
      ? {
          label: 'Export Zcash Viewing Key',
          icon: 'lucide:key-round',
          action: () => navigate(`/export-viewing-key?${query}`)
        }
      : null,
    isHardwareWallet
      ? {
          label: 'Wallet type',
          icon: 'lucide:hard-drive',
          value: `${wallet?.keySource === 'ledger' ? 'Ledger' : 'Keystone'} (hardware)`
        }
      : wallet && wallet.keySource !== 'private-key'
        ? {
            label: 'Seed Phrase',
            icon: 'lucide:panel-left',
            action: () => navigate(`/view-seed-phrase?${query}`)
          }
        : null,
    !isHardwareWallet
      ? {
          label: 'Private Key',
          icon: 'lucide:key-round',
          action: () => navigate(`/export-private-key?${query}`)
        }
      : null
  ].filter(item => item !== null)

  async function removeAccount() {
    if (!wallet || wallet.accounts.length === 1) {
      try {
        const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
        if (
          !catalog?.accounts.some(
            item => item.walletId === walletId && item.accountId === accountId
          )
        ) {
          throw new Error('Wallet inventory is unavailable')
        }
        if (!catalog.accounts.some(item => item.walletId !== walletId)) {
          throw new Error('Cannot remove the last wallet. Use Reset Wallet instead.')
        }
      } catch (error) {
        await alert({
          title: 'Unable to remove wallet',
          message: error instanceof Error ? error.message : 'Wallet inventory is unavailable'
        })
        return
      }
    }
    if (wallet?.accounts.length === 1 && !isHardwareWallet) {
      setRemoveWalletOpen(true)
      return
    }
    const ok = await confirm({
      title: 'Remove account',
      message: wallet
        ? `Remove "${accountName}"? This cannot be undone. If this is the only account in the wallet, the wallet will also be removed.`
        : `Remove "${accountName}" from this device? You will need its private key to import it again.`,
      confirmText: 'Remove',
      variant: 'danger'
    })
    if (!ok) return
    try {
      if (wallet) {
        await zcashWalletRuntimeClient.removeAccount(walletId, accountId)
      } else {
        await nativeHardwareWalletClient.removeWallet(walletId)
        const keys = importedAccountPreferenceKeys(walletId, accountId)
        const settings = useSettingsStore.getState()
        for (const key of Object.values(keys)) {
          if (settings.importedAccountPreferences[key])
            settings.setImportedAccountPreference(key, false)
        }
      }
      goBack()
    } catch (error) {
      await alert({
        title: 'Unable to remove account',
        message: error instanceof Error ? error.message : 'The account could not be removed.'
      })
    }
  }

  return (
    <div className="page-container">
      <PageHeader
        title="Account Details"
        showBack
        rightContent={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="More account actions"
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
                    : { kind: 'private-key', walletId, accountId }
                }
              />
              {isCurrentAccount && zcashEnabled && (
                <DropdownMenuItem
                  onSelect={() => openResyncZcash(walletId, accountId, account.birthdayHeight || 0)}
                >
                  <Icon icon="lucide:refresh-cw" width={16} height={16} />
                  <span className="ml-2">Resync Zcash</span>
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
            <span className="flex-1 text-lg leading-[23px]">Rename</span>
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
          <span className="text-lg leading-[23px]">Delete Account</span>
        </button>
      </div>
      {wallet && (
        <Dialog open={removeWalletOpen} onOpenChange={setRemoveWalletOpen}>
          <DialogContent position="bottom">
            <DialogHeader>
              <DialogTitle>Remove wallet</DialogTitle>
              <DialogDescription className="sr-only">Verify your secret phrase</DialogDescription>
            </DialogHeader>
            <RemoveWalletContent
              walletId={walletId}
              onRemove={async verification => {
                await zcashWalletRuntimeClient.removeAccount(walletId, accountId, verification)
                goBack()
              }}
              onCancel={() => setRemoveWalletOpen(false)}
              onViewBackup={() =>
                navigate(`/view-seed-phrase?walletId=${encodeURIComponent(walletId)}`)
              }
            />
          </DialogContent>
        </Dialog>
      )}
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent position="bottom" className="gap-4 p-5">
          <DialogHeader>
            <DialogTitle>Rename account</DialogTitle>
          </DialogHeader>
          <Input
            aria-label="Account name"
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
                  toast.error(error instanceof Error ? error.message : 'Unable to rename account')
                } finally {
                  setRenaming(false)
                }
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
