import { resolveGasStationPrimaryAccountFromCatalog } from '@/core/gas-station/primary-account'
import {
  isGasStationBindFamily,
  normalizeGasStationBindingAddress
} from '@/core/gas-station/supported-chains'
import {
  resolveWalletOwnedQuoteAsset,
  selectWalletOwnedQuoteAssetExecution
} from '@/services/swap/quote-deposit-transfer-client'
import { gasStationBalanceScope } from '@/store/gas-station-store'
import { readGasStationAccountContext } from './account-scope'
import { gasStationApi } from './api/popup-client'
import {
  approveGasStationDepositSend,
  prepareGasStationDepositSend,
  type DepositSendRequest,
  type PreparedDepositSend
} from './deposit-client'
import { ensureGasStationDepositRefundBound } from './ensure-binding'

function isActiveDepositAccount(
  context: Pick<DepositSendRequest['context'], 'network' | 'walletId' | 'accountId'>
): boolean {
  const active = readGasStationAccountContext()
  return (
    active.network === context.network &&
    active.walletId === context.walletId &&
    active.accountId === context.accountId
  )
}

export function resolveGasStationDepositSource(
  origin: Parameters<typeof resolveWalletOwnedQuoteAsset>[0],
  portfolio: Parameters<typeof resolveWalletOwnedQuoteAsset>[1],
  targets: Parameters<typeof resolveWalletOwnedQuoteAsset>[2],
  refundAddress: string
): DepositSendRequest['source'] | null {
  const owned = resolveWalletOwnedQuoteAsset(origin, portfolio, targets)
  const source = owned ? selectWalletOwnedQuoteAssetExecution(owned, 'main', undefined, true) : null
  if (!source || !isGasStationBindFamily(source.family)) return null
  const address = normalizeGasStationBindingAddress(source.family, source.refundAddress)
  return address === refundAddress ? source : null
}

export async function prepareGasStationDeposit(
  input: Omit<DepositSendRequest, 'context'> & {
    readonly context: Omit<DepositSendRequest['context'], 'boundRefundAddress' | 'isActive'>
    readonly accountCatalog: Parameters<typeof resolveGasStationPrimaryAccountFromCatalog>[0]
    readonly isCurrent: () => boolean
  }
): Promise<PreparedDepositSend | null> {
  const { context, source, isCurrent } = input
  if (!isGasStationBindFamily(source.family))
    throw new Error('Gas Station deposit route is unsupported')
  await ensureGasStationDepositRefundBound({
    mainKeyDomainId: resolveGasStationPrimaryAccountFromCatalog(input.accountCatalog)?.walletId,
    keyDomainId: context.walletId,
    scope: gasStationBalanceScope(context.network, context.walletId, context.accountId),
    family: source.family,
    address: source.refundAddress,
    api: gasStationApi,
    isCurrent
  })
  if (!isCurrent()) return null

  return prepareGasStationDepositSend({
    context: {
      ...context,
      boundRefundAddress: source.refundAddress,
      isActive: () => isActiveDepositAccount(context)
    },
    assetId: input.assetId,
    amountRaw: input.amountRaw,
    quote: input.quote,
    source
  })
}

export async function submitGasStationDeposit(
  send: PreparedDepositSend,
  scope: string | null,
  onBroadcast: () => void
): Promise<string | null> {
  try {
    const submission = await approveGasStationDepositSend(send)
    if (submission.value.status !== 'broadcast') {
      return 'Transfer is awaiting signing or broadcast. Check your activity before retrying; do not send again.'
    }

    onBroadcast()
    try {
      const { network, walletId, accountId } = send.context
      if (
        scope !== gasStationBalanceScope(network, walletId, accountId) ||
        !isActiveDepositAccount(send.context)
      ) {
        throw new Error('Wallet changed; return to this account before reporting')
      }
      await gasStationApi.reportDeposit({ deposit_address: send.quote.depositAddress })
    } catch (error) {
      console.error(error)
    }
    return null
  } catch (error) {
    return `Submission outcome is uncertain. Check activity before sending again. ${error instanceof Error ? error.message : ''}`
  }
}
