import type { BalanceReader } from '@/core/chains/contracts/balance'
import { getBitcoinChainId } from '@/core/chains/registry'
import type { Network } from '@/types'
import {
  BitcoinDiscoveryReadError,
  BitcoinPortfolioCoordinatorError,
  type ActiveBitcoinPortfolioSource,
  type BitcoinPortfolioCoordinator
} from './index'
import type { BalanceReaderFactory } from '../readers'

interface BitcoinReaderOptions {
  readonly portfolio: Pick<
    BitcoinPortfolioCoordinator,
    'readCachedActiveSource' | 'refreshActiveSource'
  >
  readonly onError?: (error: unknown) => void
  readonly onSettled?: (source: ActiveBitcoinPortfolioSource | null) => void
}

export function createBitcoinBalanceReaderFactory(
  network: Network,
  createOptions: () => BitcoinReaderOptions
): BalanceReaderFactory {
  return chain => {
    if (chain.id !== getBitcoinChainId(network)) {
      throw new Error(`Missing matching balance source for ${chain.id}`)
    }
    return bitcoinBalanceReader(createOptions())
  }
}

export function bitcoinBalanceReader({
  portfolio,
  onError,
  onSettled
}: BitcoinReaderOptions): BalanceReader {
  let background: ActiveBitcoinPortfolioSource | null = null
  const updatedAt = (source: ActiveBitcoinPortfolioSource) =>
    source.source.balances.reduce((latest, balance) => Math.max(latest, balance.updatedAt), 0)
  const readCachedActiveSource = async () => {
    const cached = await portfolio.readCachedActiveSource()
    if (
      cached &&
      background &&
      cached.generationId === background.generationId &&
      cached.chainAccount.id === background.chainAccount.id &&
      updatedAt(background) >= updatedAt(cached)
    )
      return background
    return cached
  }
  return {
    readCachedActiveSource,
    refreshInvalidatedSource: () => portfolio.refreshActiveSource({ requireNewScan: true }),
    refreshActiveSource: () => {
      void portfolio
        .refreshActiveSource()
        .then(source => {
          background = source
          onSettled?.(source)
        })
        .catch(error => onError?.(error))
      return readCachedActiveSource()
    },
    reportError: (error, chainId) => {
      const bitcoin = error instanceof BitcoinPortfolioCoordinatorError ? error : null
      const discovery = bitcoin?.cause instanceof BitcoinDiscoveryReadError ? bitcoin.cause : null
      console.error(
        '[Portfolio] Source unavailable:',
        chainId,
        ...[bitcoin?.stage, discovery?.stage].filter(Boolean),
        discovery?.cause ?? bitcoin?.cause ?? error
      )
    }
  }
}
