import { findBuiltinEvmNetworkConfig } from '@/config/networks'
import type { DisplayedErc20Metadata } from '@/core/chains/evm/displayed-erc20-metadata'
import type {
  LedgerClusterTransfer,
  LedgerConfidentialSigningPurpose
} from '@/core/keyring/protocol/ledger-signing'
import type { SigningSummary } from '@/core/keyring/domain'
import { getNearSwapTransactionLabel } from '@/services/swap/rhea/near-swap-transaction-label'
import { english, type Translator } from '@/i18n/translator'
import { formatAmount } from '@/lib/number-format'
import { formatActivityTokenAmount } from '@/services/portfolio/portfolio-format'
import { bundledTrustedErc20Metadata } from '@/services/hardware/signing-review/evm-review-metadata'
import { presentEvmDappConfirmation } from '@/services/hardware/signing-review/evm-confirmation-template'
import {
  buildSigningSummaryReviewModel,
  type EvmReviewPresentationOptions
} from '@/services/hardware/signing-review'

export function ledgerSigningEvmPresentation(
  chainId: string,
  networkMode: 'mainnet' | 'testnet',
  displayTokenMetadata?: readonly DisplayedErc20Metadata[]
): EvmReviewPresentationOptions {
  const evmNetwork = findBuiltinEvmNetworkConfig(networkMode, chainId)
  return {
    tokenMetadata: bundledTrustedErc20Metadata(evmNetwork?.networkMode ?? networkMode, chainId),
    ...(displayTokenMetadata ? { displayTokenMetadata } : {}),
    ...(evmNetwork
      ? {
          nativeCurrency: {
            symbol: evmNetwork.nativeCurrency.symbol,
            decimals: evmNetwork.nativeCurrency.decimals
          }
        }
      : {})
  }
}

function namedAmount(raw: string, decimals: number, symbol: string): string {
  const amount = formatAmount(raw, decimals)
  return `${amount || '0'} ${symbol}`
}

function evmOperationTitle(
  summary: SigningSummary,
  presentation: EvmReviewPresentationOptions,
  t: Translator
): string | null {
  const confirmation = presentEvmDappConfirmation(summary, presentation, undefined, t)
  if (!confirmation) return null
  if (confirmation.kind === 'spending-cap-transaction') {
    const amount = confirmation.unlimited
      ? `${t('dapp.unlimited')} ${confirmation.token.symbol}`
      : namedAmount(confirmation.amountRaw, confirmation.token.decimals, confirmation.token.symbol)
    return `${t('activity.approve')} ${amount}`
  }
  if (confirmation.kind !== 'sending') return null
  if (confirmation.asset.kind === 'native') {
    if (!presentation.nativeCurrency) return null
    return `${t('common.send')} ${namedAmount(
      confirmation.amountRaw,
      confirmation.asset.decimals,
      confirmation.asset.symbol
    )}`
  }
  if (confirmation.asset.symbol === null || confirmation.asset.decimals === null) return null
  return `${t('common.send')} ${namedAmount(
    confirmation.amountRaw,
    confirmation.asset.decimals,
    confirmation.asset.symbol
  )}`
}

export function ledgerSigningStepTitle(
  summary: SigningSummary,
  options: {
    readonly purpose?: LedgerConfidentialSigningPurpose
    readonly clusterTransfer?: LedgerClusterTransfer
    readonly evmPresentation?: EvmReviewPresentationOptions
    readonly t?: Translator
  } = {}
): string {
  const t = options.t ?? english
  if (options.purpose === 'confidential-session') return t('hardware.authorizeConfidential')
  if (options.purpose === 'confidential-order-status') return t('hardware.authorizeTracking')
  if (options.clusterTransfer) {
    const transfer = options.clusterTransfer
    const amount = formatActivityTokenAmount(transfer.amountRaw, transfer.decimals)
    return `${t('hardware.clusterTransfer', {
      current: transfer.sequence,
      total: transfer.total
    })} · ${amount} ${transfer.symbol}`
  }
  if (summary.schema === 'near.transaction.v1') return getNearSwapTransactionLabel(summary)
  if (summary.schema.startsWith('evm.')) {
    const named = evmOperationTitle(summary, options.evmPresentation ?? {}, t)
    if (named) return named
  }
  return buildSigningSummaryReviewModel(summary, options.evmPresentation ?? {}, t).title
}

export function ledgerDurableStepTitle(
  summary: SigningSummary,
  fallback: string,
  options: {
    readonly evmPresentation?: EvmReviewPresentationOptions
    readonly t?: Translator
  } = {}
): string {
  const t = options.t ?? english
  const presentation = options.evmPresentation ?? {}
  const helper = ledgerSigningStepTitle(summary, { evmPresentation: presentation, t })
  const review = buildSigningSummaryReviewModel(summary, presentation, t).title
  return helper === review ? fallback : helper
}
