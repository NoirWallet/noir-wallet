import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import {
  useTokenPickerDiscovery,
  type TokenPickerDiscovery
} from '@/popup/hooks/useTokenPickerDiscovery'
import { isEvmTokenContractAddress } from '@/services/tokens/token-address-discovery'
import { Button } from '../ui/button'
import { TokenIcon } from './TokenIcon'

interface TokenAddressResultsProps {
  discovery: TokenPickerDiscovery
  search: string
  knownChainIds: readonly string[]
  hasMatches: boolean
}

export function TokenAddressResults(props: TokenAddressResultsProps) {
  const { discovery } = props
  const address = props.search.trim().toLowerCase()
  if (!isEvmTokenContractAddress(address) || !discovery.chainIds.length) return null
  return (
    <AddressMatches
      key={JSON.stringify([discovery.scopeKey, address, discovery.chainIds])}
      {...props}
      search={address}
    />
  )
}

function AddressMatches({
  discovery,
  search,
  knownChainIds,
  hasMatches
}: TokenAddressResultsProps) {
  const { t } = useTranslation()
  const { matches, searching, adding, added, failed, add } = useTokenPickerDiscovery(
    discovery,
    search,
    knownChainIds
  )
  if (!matches.length && !searching && !hasMatches) {
    return (
      <p role="status" className="px-3 py-3 text-sm text-muted">
        {added ?? t(discovery.rpcOnly ? 'common.tokenUnverified' : 'common.noTokens')}
      </p>
    )
  }
  return (
    <>
      {matches.map(match => {
        const { chainId, token, networkName } = match
        const busy = adding === chainId
        return (
          <div
            key={chainId}
            className="flex min-w-0 items-center gap-3 rounded-lg px-3 py-3 transition-colors focus-within:bg-card hover:bg-card"
          >
            <TokenIcon token={token} size={32} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{token.symbol}</p>
              <p title={search} className="truncate text-xs text-muted">
                {networkName} · {formatSortAddress(search)}
              </p>
              {failed === chainId && (
                <p role="alert" className="text-xs text-destructive">
                  {t('networks.addTokenFailed')}
                </p>
              )}
            </div>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="shrink-0 gap-1"
              isLoading={busy}
              disabled={adding !== null}
              aria-label={t(busy ? 'common.addingToWallet' : 'common.addToWallet', {
                symbol: token.symbol,
                network: networkName
              })}
              onClick={() => void add(match)}
            >
              {!busy && <Icon icon="lucide:plus" className="size-4" />}
              {t(busy ? 'common.adding' : 'common.add')}
            </Button>
          </div>
        )
      })}
      {searching && !matches.length && !hasMatches && (
        <p role="status" className="px-3 py-3 text-xs text-muted">
          {t('common.verifyingToken')}
        </p>
      )}
    </>
  )
}
