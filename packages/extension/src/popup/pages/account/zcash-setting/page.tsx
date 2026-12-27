import { useWalletStore } from '@/store/wallet-store'
import { MissingAccount } from '../missing-account'
import { useAccountRoute } from '../use-account-route'
import { AccountZcashSettings } from './page-shell'

export function ZcashSettings() {
  const { walletId, accountId } = useAccountRoute()
  const wallet = useWalletStore(state => state.wallets.find(candidate => candidate.id === walletId))
  const account = wallet?.accounts.find(candidate => candidate.id === accountId)
  if (!walletId || !accountId || !account) return <MissingAccount title="portfolio.zcashSettings" />
  return (
    <AccountZcashSettings key={`${walletId}:${accountId}`} walletId={walletId} account={account} />
  )
}
