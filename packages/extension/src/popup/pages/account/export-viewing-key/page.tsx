import { useLocation } from 'react-router-dom'
import { NETWORKS } from '@/config/networks'
import { supportsZcashViewingKeyExport } from '@/core/wallet/account-network-selection'
import { getAccountDisplayName } from '@/lib/format'
import { CopyToast } from '@/popup/components/common/CopyToast'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useTranslation } from '@/i18n'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { useWalletStore } from '@/store/wallet-store'
import type { Network } from '@/types'
import { useAccountRoute } from '../use-account-route'
import { useExport } from './hooks/use-export'

export function ExportViewingKey() {
  const { t } = useTranslation()
  const { key: locationKey } = useLocation()
  const { walletId, accountId } = useAccountRoute()
  const { wallets, accountDisplayNames, currentNetwork } = useWalletStore()
  const wallet = wallets.find(item => item.id === walletId)
  const account = wallet?.accounts.find(item => item.id === accountId)
  return (
    <div className="page-container">
      <PageHeader title={t('account.viewingKeyTitle')} showBack />
      {wallet && account && supportsZcashViewingKeyExport(wallet, account, currentNetwork) ? (
        <ViewingKeySession
          key={JSON.stringify([locationKey, currentNetwork, wallet.id, account.id])}
          walletId={wallet.id}
          accountId={account.id}
          accountName={getAccountDisplayName(
            wallet.id,
            account.id,
            account.name,
            accountDisplayNames
          )}
          network={currentNetwork}
        />
      ) : (
        <div className="page-content">
          <InlineError message={t('account.viewingKeyUnavailable')} />
        </div>
      )}
    </div>
  )
}

function ViewingKeySession({
  walletId,
  accountId,
  accountName,
  network
}: {
  walletId: string
  accountId: string
  accountName: string
  network: Network
}) {
  const {
    password,
    viewingKey,
    error,
    exporting,
    expired,
    copyFailed,
    showToast,
    setPassword,
    reveal,
    copy
  } = useExport(walletId, accountId, network)
  const { t } = useTranslation()
  return (
    <>
      {expired ? (
        <div className="page-content">
          <InlineError message={t('account.viewingKeyExpired')} />
        </div>
      ) : (
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={event => void reveal(event)}>
          <div className="page-content space-y-5">
            <p className="break-words text-sm text-muted">
              {accountName} · {NETWORKS[network].name}
            </p>
            <TransactionNotice message={t('account.viewingKeyWarning')} />
            {viewingKey ? (
              <div className="select-all break-all rounded-xl border border-border bg-card p-4 font-mono text-xs leading-5">
                {viewingKey}
              </div>
            ) : (
              <div>
                <label htmlFor="viewing-key-password" className="mb-2 block text-sm text-muted">
                  {t('account.walletPassword')}
                </label>
                <Input
                  id="viewing-key-password"
                  type="password"
                  autoComplete="current-password"
                  className="h-[46px] rounded-xl"
                  value={password}
                  disabled={exporting}
                  onChange={event => setPassword(event.target.value)}
                />
              </div>
            )}
            {error && <InlineError message={error} />}
          </div>
          <div className="page-footer">
            {viewingKey ? (
              <Button type="button" className="h-[45px] w-full" onClick={copy}>
                {t('account.copyViewingKey')}
              </Button>
            ) : (
              <Button
                type="submit"
                variant="destructive"
                className="h-[45px] w-full"
                disabled={!password}
                isLoading={exporting}
              >
                {t('account.revealViewingKey')}
              </Button>
            )}
          </div>
        </form>
      )}
      <CopyToast show={!expired && showToast} error={copyFailed} />
    </>
  )
}
