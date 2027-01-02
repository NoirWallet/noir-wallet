import { english, type Translator } from '@/i18n/translator'
import { isUserRejectedSigning } from '@/lib/signing-rejection'
import { resolveGasStationPrimaryAccountFromCatalog } from '@/core/gas-station/primary-account'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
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
  isBroadcastGasStationDeposit,
  prepareGasStationDepositSend,
  type DepositSendRequest,
  type PreparedDepositSend,
  type ZcashDepositSendDependencies
} from './deposit-client'
import {
  gasStationPrimaryNeedsZecDepositCredit,
  resolveGasStationDepositGasCredit,
  type GasStationDepositCreditFamily
} from './deposit-quote'
import {
  ensureGasStationDepositBindings,
  resolveGasStationPrimaryZecCreditAddress,
  resolveGasStationZecBindingAddress
} from './ensure-binding'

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
    readonly accountCatalog: AccountNetworksCatalogView | null
    readonly creditAccount: {
      readonly chainFamily: GasStationDepositCreditFamily
      readonly address: string
    }
    readonly isCurrent: () => boolean
  }
): Promise<PreparedDepositSend | null> {
  const { context, source, isCurrent } = input
  if (source.family !== 'zcash' && !isGasStationBindFamily(source.family))
    throw new Error('Gas Station deposit route is unsupported')
  const mainKeyDomainId = resolveGasStationPrimaryAccountFromCatalog(input.accountCatalog)?.walletId
  if (!isCurrent() || !isActiveDepositAccount(context)) return null
  const catalogCredit = resolveGasStationDepositGasCredit(
    input.accountCatalog,
    source.family,
    source.chain.chain.id
  )
  const credit =
    catalogCredit ??
    (input.creditAccount.chainFamily === 'zec' &&
    gasStationPrimaryNeedsZecDepositCredit(
      input.accountCatalog,
      source.family,
      source.chain.chain.id
    )
      ? { chainFamily: 'zec' as const, address: await resolveGasStationPrimaryZecCreditAddress() }
      : null)
  if (
    !credit ||
    credit.chainFamily !== input.creditAccount.chainFamily ||
    credit.address !==
      normalizeGasStationBindingAddress(credit.chainFamily, input.creditAccount.address)
  ) {
    throw new Error('Gas Station deposit credit account has changed')
  }
  if (!isCurrent() || !isActiveDepositAccount(context)) return null
  const refund =
    source.family === 'zcash'
      ? mainKeyDomainId === context.walletId && context.account?.walletSource.kind === 'software'
        ? { family: 'zec' as const, address: await resolveGasStationZecBindingAddress() }
        : null
      : { family: source.family, address: source.refundAddress }
  if (!isCurrent() || !isActiveDepositAccount(context)) return null
  await ensureGasStationDepositBindings({
    mainKeyDomainId,
    keyDomainId: context.walletId,
    scope: gasStationBalanceScope(context.network, context.walletId, context.accountId),
    refund,
    credit: { family: credit.chainFamily, address: credit.address },
    api: gasStationApi,
    isCurrent: () => isCurrent() && isActiveDepositAccount(context)
  })
  if (!isCurrent() || !isActiveDepositAccount(context)) return null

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
  onBroadcast: () => void,
  zcash?: ZcashDepositSendDependencies,
  t: Translator = english
): Promise<string | null> {
  try {
    const submission = await approveGasStationDepositSend(send, undefined, zcash)
    if (submission.family === 'zcash' && submission.value.step === 'failed') {
      return t('gasStation.zcashDepositFailed')
    }
    if (!isBroadcastGasStationDeposit(submission)) {
      return t('gasStation.awaitingBroadcast')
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
    } catch {
      console.error('[Gas Station] Deposit reporting failed')
    }
    return null
  } catch (cause) {
    return isUserRejectedSigning(cause)
      ? t('signing.rejected')
      : t('gasStation.submissionUncertain')
  }
}
