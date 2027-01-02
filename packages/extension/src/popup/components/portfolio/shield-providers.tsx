import type { ReactNode } from 'react'
import nearLogo from '@/images/figma-near-confidential.svg'
import zcashLogo from '@/images/figma-zcash-shield.svg'
import type { ChainDefinition } from '@/core/chains/registry'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { MessageKey } from '@/i18n'
import { cn } from '@/lib/utils'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import { shieldSupportAdapters } from '@/services/shield/provider-presentation'

export const SHIELD_PROVIDERS: Readonly<
  Record<
    ShieldProvider,
    { name: string; detailName: string; descriptionKey: MessageKey; logo: string; tint: string }
  >
> = {
  'near-confidential': {
    name: 'NEAR Confidential',
    detailName: 'NEAR Confidential Intents',
    descriptionKey: 'portfolio.nearDescription',
    logo: nearLogo,
    tint: '#0c6e57'
  },
  'zcash-shield': {
    name: 'Zcash Shield',
    detailName: 'Zcash Shield',
    descriptionKey: 'portfolio.zcashDescription',
    logo: zcashLogo,
    tint: '#424252'
  }
}

export function ShieldProviderLabel({
  provider,
  detailed = false,
  children
}: {
  readonly provider: ShieldProvider
  readonly detailed?: boolean
  readonly children?: ReactNode
}) {
  const { logo, name, detailName } = SHIELD_PROVIDERS[provider]
  return (
    <span className="inline-flex items-center gap-2">
      <img src={logo} alt="" className="size-5 rounded" />
      {detailed ? detailName : name}
      {children}
    </span>
  )
}

export function ShieldProviderSupport({
  provider,
  networks,
  tokens
}: {
  readonly provider: ShieldProvider
  readonly networks: readonly ChainDefinition[]
  readonly tokens: readonly SwapToken[] | null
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
