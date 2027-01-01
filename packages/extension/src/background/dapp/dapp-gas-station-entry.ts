import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { readActiveWalletScope } from '../account/active-scope'
import { scopedGasStationApi } from '../gas-station/gas-station'
import { supportsGasStationSigning, type GasStationSigningSource } from '@/core/gas-station/signing'
import { findGasEnabledStationChain } from '@/services/gas-station/operation'
import { stationCoversDAppNetworkFee } from '@/services/gas-station/dapp-entry'
import { inflateGasStationGasAmount } from '@/services/gas-station/requirement'
import type { Network } from '@/types'

async function readDappGasStationApi() {
  const scope = await readActiveWalletScope()
  if (!scope || scope.network !== DEFAULT_NETWORK) return null
  return scopedGasStationApi(scope)
}

export interface DappGasStationEntry {
  /** Mainnet + Station-enabled chain + signing-capable account; read failures are unavailable. */
  readonly available: (walletSource: unknown) => Promise<boolean>
  /**
   * Entry rule when another funded path exists (EVM Incognito): the Station balance must
   * already cover this network fee. Chains without such a path fund inside the review.
   */
  readonly coversNetworkFee: (input: {
    readonly feeRaw: string
    readonly standardFeeRaw: string | null
  }) => Promise<boolean>
}

/**
 * Gas Station entry rules shared by the dApp handlers; only consulted on insufficient
 * funds, and only on mainnet. Injected so the handlers stay importable from Node tests.
 */
export function createDappGasStationEntry(input: {
  readonly networkMode: Network
  readonly chainId: string
  /** Present only when the Station balance must cover the fee before the review opens. */
  readonly nativeDecimals?: number
}): DappGasStationEntry | undefined {
  if (input.networkMode !== 'mainnet') return undefined
  return {
    available: async (walletSource: unknown) => {
      try {
        if (!supportsGasStationSigning(walletSource as GasStationSigningSource)) return false
        const api = await readDappGasStationApi()
        if (!api) return false
        return findGasEnabledStationChain(await api.chains(), input.chainId) !== null
      } catch {
        return false
      }
    },
    coversNetworkFee: async fee => {
      // Without a funded fallback flow the user tops up inside the review instead.
      if (input.nativeDecimals === undefined) return true
      try {
        const api = await readDappGasStationApi()
        if (!api) return false
        const listed = findGasEnabledStationChain(await api.chains(), input.chainId)
        if (!listed) return false
        const amount = inflateGasStationGasAmount(fee.feeRaw)
        const [quote, balance] = await Promise.all([api.quote(listed.chain, amount), api.balance()])
        return stationCoversDAppNetworkFee({
          quote,
          stationAvailableUsd: balance.available,
          feeRaw: fee.feeRaw,
          standardFeeRaw: fee.standardFeeRaw,
          nativeDecimals: input.nativeDecimals
        })
      } catch {
        return false
      }
    }
  }
}
