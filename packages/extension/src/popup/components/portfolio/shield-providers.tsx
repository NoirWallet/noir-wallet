import type { ChainDefinition } from '@/core/chains/registry'
import type { NearIntentsToken } from '@/services/clients/near-intents/types'
import { cn } from '@/lib/utils'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { ShieldProvider } from '@/popup/services/asset-domains'
import {
  SHIELD_PROVIDERS,
  shieldSupportAdapters
} from '@/popup/pages/shield/model/provider-presentation'

export const IRONWOOD_SHIELD_DESCRIPTION =
  'Shielding moves your ZEC into Ironwood, Zcash’s shielded pool. Transfers within the pool keep both wallet addresses and the amount private.'

export function ShieldProviderSupport({
  provider,
  networks,
  tokens
}: {
  readonly provider: ShieldProvider
  readonly networks: readonly ChainDefinition[]
  readonly tokens: readonly NearIntentsToken[] | null
}) {
  const support = shieldSupportAdapters[provider](networks, tokens)
  return (
    <span className="grid grid-cols-2 gap-2 text-center text-sm text-wallet-secondary">
      <span className="min-w-0">
        <span
          aria-hidden="true"
          className="flex min-h-5 flex-wrap items-center justify-center gap-1"
        >
          {support.networks.map((chain, index) => (
            <ChainIcon
              key={`${chain}:${index}`}
              chain={chain}
              width={17}
              height={17}
              showTooltip={false}
              className={cn(
                chain !== 'evm' &&
                  provider === 'near-confidential' &&
                  'shrink-0 rounded-full border border-background'
              )}
            />
          ))}
        </span>
        <span className="mt-1 block">{support.networkLabel}</span>
      </span>
      <span className="min-w-0">
        <span aria-hidden="true" className="flex min-h-5 items-center justify-center -space-x-1">
          {support.tokens.map(entry => (
            <TokenIcon
              key={'token' in entry ? entry.token.assetId : entry.symbol}
              {...entry}
              showChainBadge={false}
              size={17}
              className={
                'token' in entry ? 'shrink-0 rounded-full border border-background' : undefined
              }
            />
          ))}
        </span>
        <span className="mt-1 block">{support.tokenLabel}</span>
      </span>
    </span>
  )
}

export function ShieldProviderLogo({
  provider,
  size = 36
}: {
  readonly provider: ShieldProvider
  readonly size?: number
}) {
  return (
    <img
      src={SHIELD_PROVIDERS[provider].logo}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      className="shrink-0 rounded-[5px] object-contain"
    />
  )
}
