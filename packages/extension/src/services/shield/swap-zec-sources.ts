import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { getZcashChainId } from '@/core/chains/registry'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import type { FundingSource, Network, ZcashBalance } from '@/types'
export {
  resolveShieldNativeZecSwapAvailable,
  hasNativeZecConfidentialSwapRoute,
  canFundNativeZecConfidential,
  canSwapNativeShieldZec
} from '@/services/shield/providers/zcash-shield'
import { ZEC_DECIMALS } from '@/config/wallet'
import { formatSortAddress } from '@/lib/format'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { bonsaiFundingLabels } from '@/services/account/account-network-presentation'
import { getZcashFundingReceivers } from '@/services/send/zcash-send-validation'
import type { ShieldFundingAsset } from './transfer'
import { getZcashTokenPickerChain } from './transfer'
import { selectShieldProvider, shieldProviders } from '@/services/shield/provider-registry'
import type { ShieldProvider } from '@/services/shield/provider-registry'
import { isSameSwapAsset } from '@/core/transactions/rhea-swap-asset-identity'

export type ShieldSwapZecSourceKind = 'intents' | `native-${FundingSource}`
export type NativeZecSwapRow = ReturnType<typeof buildZcashSwapRows>['sources'][number]

export function selectZcashSwapSource(
  rows: readonly NativeZecSwapRow[],
  fundingSource: FundingSource,
  address?: string
) {
  return rows.find(
    row =>
      row.zcashFundingSource === fundingSource &&
      (address === undefined || row.option.address === address)
  )
}

export function buildZcashSwapRows(
  options: readonly FundingSourceOption[],
  balance: ZcashBalance | null,
  network: Network,
  priceUsd?: string | number | null
) {
  const chain = getZcashTokenPickerChain(network)
  const row = (option: FundingSourceOption, multiple = false) => ({
    ...chain,
    key: `${option.type}:${option.address}`,
    assetId: ZEC_ZCASH_ASSET,
    symbol: 'ZEC',
    nativeIconChain: 'zcash',
    zcashFundingSource: option.type,
    searchTerms: ['ZEC', 'Zcash', option.type, bonsaiFundingLabels[option.type], option.address],
    subtitle: multiple ? formatSortAddress(option.address) : chain.chainName,
    title: multiple ? option.address : undefined,
    availableRaw: parseDisplayUnitAmount(option.available, ZEC_DECIMALS),
    decimals: ZEC_DECIMALS,
    priceUsd,
    option
  })
  const destinations = options.filter(option => option.address).map(option => row(option))
  const sources = shieldProviders['zcash-shield'].fundingOptions(options).flatMap(option => {
    const receivers = getZcashFundingReceivers(option, balance)
    return receivers.map(receiver => ({
      ...row(receiver, receivers.length > 1),
      quoteSourceAddress: receiver.type === 'bonsai' ? receiver.address : undefined,
      refundAddress:
        receiver.type === 'shielded'
          ? options.find(item => item.type === 'transparent')?.address
          : receiver.address
    }))
  })
  return { sources, destinations }
}

export function parseShieldSwapZecSourceParam(
  value: string | null | undefined
): FundingSource | 'intents' | null {
  if (value === 'intents') return 'intents'
  if (value === 'native' || value === 'native-shielded') return 'shielded'
  if (value === 'native-transparent') return 'transparent'
  if (value === 'native-bonsai') return 'bonsai'
  return null
}

export function shieldSwapZecSourceParam(kind: ShieldSwapZecSourceKind): string {
  return kind === 'native-shielded' ? 'native' : kind
}

export function resolveDefaultShieldZecSource(input: {
  readonly nativeZecShieldAvailable: boolean
  readonly nativeZecConfidentialAvailable: boolean
  readonly confidentialShieldAvailable: boolean
  readonly savedTokenInId?: string | null
}): ShieldSwapZecSourceKind {
  const available: ShieldProvider[] = []
  if (input.nativeZecShieldAvailable && input.nativeZecConfidentialAvailable)
    available.push('zcash-shield')
  if (input.confidentialShieldAvailable) available.push('near-confidential')
  const preferred = isSameSwapAsset(ZEC_ZCASH_ASSET, input.savedTokenInId)
    ? 'zcash-shield'
    : 'near-confidential'
  return selectShieldProvider(available, null, preferred) === 'zcash-shield'
    ? 'native-shielded'
    : 'intents'
}

export function buildShieldSwapZecSourceOption(input: {
  readonly network: Network
  readonly sources: readonly ShieldFundingAsset[]
  readonly balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
}) {
  const candidates = input.sources.filter(
    asset =>
      asset.managed.protocolAssetId === ZEC_ZCASH_ASSET &&
      asset.chain.chain.id === getZcashChainId(input.network)
  )
  const source = shieldProviders['near-confidential'].selectFundingAsset(
    candidates,
    ZEC_ZCASH_ASSET,
    input.balances
  )
  if (!source) return null
  const { asset, availableRaw } = source
  return {
    key: asset.asset.asset.id,
    assetId: ZEC_ZCASH_ASSET,
    symbol: asset.asset.metadata.symbol,
    iconUrl: asset.asset.metadata.iconUrl,
    ...getZcashTokenPickerChain(input.network),
    sourceLabel: 'NEAR Confidential',
    nativeIconChain: 'zcash',
    availableRaw,
    decimals: asset.asset.metadata.decimals
  }
}
