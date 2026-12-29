import type { ActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import type { ChainDefinition } from '@/core/chains/registry'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { requireAccountTransfer } from '@/services/chains'
import type { Network } from '@/types'
import { SHIELD_RECEIVE_SLIPPAGE_BPS } from '../receive'
import { solanaShieldRefundAddress, type SolanaShieldDepositAsset } from '../solana-shield-deposit'
import { externalShieldDepositClient } from './client'
import {
  assertExternalShieldDepositQuoteFresh,
  isExternalShieldDepositAwaitingSubmission,
  isExternalShieldDepositExpired,
  matchesExternalShieldDepositRequest
} from './external-deposit'

interface ExternalPayment {
  readonly network: Network
  readonly account: ActiveAccountIdentity
  readonly refundAddress: string
}

export interface ShieldReceiveAsset {
  readonly assetId: string
  readonly chain: ChainDefinition
  readonly token: SwapToken
}

export async function createExternalShieldPayment(
  input: ExternalPayment & {
    readonly asset: ShieldReceiveAsset
    readonly requestId: string
    readonly amountRaw?: string
  }
) {
  const { network, account, asset, requestId, amountRaw } = input
  const receive = amountRaw === undefined
  const refundAddress = receive ? input.refundAddress.trim() : input.refundAddress
  const request = {
    network,
    keyDomainId: account.walletId,
    accountId: account.accountId,
    source: {
      chainId: asset.chain.id,
      chainName: asset.chain.displayName,
      assetId: asset.assetId,
      protocolAssetId: asset.token.assetId,
      ...(receive ? {} : { amountRaw })
    },
    refundAddress,
    ...(receive ? { slippageBps: SHIELD_RECEIVE_SLIPPAGE_BPS } : {}),
    requestId
  }
  const deposit = await externalShieldDepositClient.create(request)
  if (
    !matchesExternalShieldDepositRequest(deposit, request, requestId, undefined) ||
    deposit.source.chainId !== asset.chain.id ||
    deposit.source.assetId !== asset.assetId ||
    deposit.source.protocolAssetId !== asset.token.assetId ||
    deposit.destinationAssetId !== asset.assetId ||
    deposit.destinationProtocolAssetId !== undefined ||
    deposit.refundAddress !== refundAddress ||
    (receive
      ? deposit.amountMode !== 'minimum' || deposit.slippageBps !== SHIELD_RECEIVE_SLIPPAGE_BPS
      : deposit.amountMode === 'minimum' || deposit.amountRaw !== amountRaw)
  ) {
    throw new Error(
      receive
        ? 'Receiving address scope mismatch'
        : 'Shield deposit quote does not match this transfer'
    )
  }
  return deposit
}

export async function prepareSolanaShieldDeposit(
  input: ExternalPayment & {
    readonly activeAccount: AccountNetworksView | null
    readonly item: SolanaShieldDepositAsset
    readonly amountRaw: string
    readonly signal: AbortSignal
  }
) {
  const { network, account, activeAccount, item, refundAddress } = input
  const adapter = requireAccountTransfer('solana', item.chain.id, activeAccount)
  const { amountRaw, signal } = input
  signal.throwIfAborted()
  if (
    activeAccount?.walletId !== account.walletId ||
    activeAccount.accountId !== account.accountId ||
    solanaShieldRefundAddress(activeAccount, item.chain.id) !== refundAddress
  ) {
    throw new Error('External Shield deposit Account changed')
  }
  const deposit = await createExternalShieldPayment({
    network,
    account,
    asset: { chain: item.chain, token: item.token, assetId: item.asset.asset.id },
    amountRaw,
    refundAddress,
    requestId: crypto.randomUUID()
  })
  signal.throwIfAborted()
  if (
    !isExternalShieldDepositAwaitingSubmission(deposit) ||
    deposit.depositMemo ||
    deposit.sourceDecimals !== item.asset.metadata.decimals
  ) {
    throw new Error('Shield deposit quote does not match this transfer')
  }
  assertExternalShieldDepositQuoteFresh(deposit, Date.now())
  const transfer = await adapter.buildTransaction({
    assetId: item.asset.asset.id,
    recipient: deposit.depositAddress,
    amountRaw
  })
  const pending = {
    deposit,
    transfer,
    expiresAt: Math.min(deposit.expiresAt, transfer.review.expiresAt),
    cancel: () => adapter.reject(transfer.graph.root.id).catch(() => {})
  }
  if (signal.aborted || transfer.graph.root.intent?.sender?.address !== refundAddress) {
    void pending.cancel()
    signal.throwIfAborted()
    throw new Error('Shield deposit sender does not match the refund address')
  }
  return pending
}

export type PreparedSolanaShieldDeposit = Awaited<ReturnType<typeof prepareSolanaShieldDeposit>>

export function isSolanaShieldReviewExpired({ deposit, expiresAt }: PreparedSolanaShieldDeposit) {
  const now = Date.now()
  return (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    isExternalShieldDepositExpired(deposit, now)
  )
}

export async function sendSolanaShieldDeposit(
  pending: PreparedSolanaShieldDeposit,
  account: AccountNetworksView | null
) {
  const { deposit, transfer } = pending
  if (isSolanaShieldReviewExpired(pending)) return false
  if (
    account?.walletId !== deposit.keyDomainId ||
    account.accountId !== deposit.accountId ||
    solanaShieldRefundAddress(account, deposit.source.chainId) !== deposit.refundAddress
  ) {
    throw new Error('External Shield deposit Account changed')
  }
  await requireAccountTransfer('solana', deposit.source.chainId, account).sendTransaction(transfer)
  return true
}
