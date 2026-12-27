import type { FeeQuote } from '@/config/fee'
import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { dappManager } from '@/core/dapp/dapp-manager'
import { getZcashChainId } from '@/core/chains/registry'
import { getWorkerClient } from '@/infrastructure/worker/client'
import { safeBig } from '@/lib/big'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { pendingRequestsManager, type PendingRequest } from './pending-requests'
import { approvalContextMatches } from './approval-context-policy'
import { credentialSession } from '../wallet/credential-session'
import { accountContextTransition } from '../account/account-context-transition'
import { syncScheduler, withTxSyncPause } from '../sync/sync-scheduler'

export const ZCASH_APPROVAL_ACTIONS = Object.freeze([
  'connect',
  'sendTransaction',
  'signMessage',
  'shieldFunds',
  'exportViewingKey'
])

export async function getApprovalContext(requestId: string): Promise<PendingRequest> {
  const request = pendingRequestsManager.get(requestId)
  if (!request) throw new Error('Request not found or expired')
  if (!ZCASH_APPROVAL_ACTIONS.includes(request.action)) return request

  await rehydrateWalletStore()
  const authorization = await dappManager.getAuthorization(
    request.origin,
    getZcashChainId(request.network)
  )
  const locked = !(await credentialSession.hasUnlockSession())
  const state = useWalletStore.getState()
  const accountAuthorized = authorization.accounts.some(
    account => account.walletId === request.walletId && account.accountId === request.accountId
  )
  if (
    !approvalContextMatches({
      action: request.action,
      requestNetwork: request.network,
      currentNetwork: state.currentNetwork,
      requestWalletId: request.walletId,
      requestAccountId: request.accountId,
      currentWalletId: state.currentWalletId,
      currentAccountId: state.currentAccountId,
      accountExists: !!state.getAccount(request.walletId, request.accountId),
      locked,
      authorizationRevision: request.authorizationRevision,
      currentAuthorizationRevision: authorization.revision,
      accountAuthorized,
      requestStillPending: pendingRequestsManager.get(requestId) === request
    })
  ) {
    pendingRequestsManager.cancel(requestId)
    throw new Error('Wallet account or site connection changed. Reconnect and try again.')
  }
  return request
}

export async function estimateApprovalFee(
  requestId: string,
  selection: { marginalFeeZats?: number; feeQuoteId?: string; feeTier?: unknown } = {}
): Promise<{ fee: string; marginalFeeZats: string; feeQuote: FeeQuote }> {
  const request = await getApprovalContext(requestId)
  if (request.action !== 'shieldFunds' && request.action !== 'sendTransaction') {
    throw new Error('Request does not support fee estimation')
  }
  if (request.data.fundingSource === 'bonsai')
    throw new Error('Bonsai fees are fixed by the wallet.')
  const estimate = (assertRetryScope?: () => void) =>
    accountContextTransition.runActiveOperationWhenReady(
      whenReady => withTxSyncPause(request.walletId, whenReady),
      async () => {
        await getApprovalContext(requestId)
        await backgroundZcashWalletRuntime.prepareDAppAccount(request.walletId, request.accountId)
        const core = await backgroundZcashWalletRuntime.getWalletCore(
          request.walletId,
          request.accountId
        )
        await getApprovalContext(requestId)
        const account = useWalletStore.getState().getAccount(request.walletId, request.accountId)
        if (!account) throw new Error('Account is no longer available')
        const client = getWorkerClient(request.walletId)
        if (
          selection.feeTier !== undefined &&
          selection.feeTier !== 'standard' &&
          selection.feeTier !== 'fast'
        ) {
          throw new Error('Invalid network fee tier')
        }
        const quote =
          selection.feeQuoteId === undefined
            ? await client.getFeeQuote(undefined, account.derivationIndex)
            : undefined
        const marginalFeeZats = quote
          ? marginalFeeForTier(selection.feeTier ?? 'standard', quote.standardMarginalFeeZats)
          : selection.marginalFeeZats
        const feeQuoteId = quote?.id ?? selection.feeQuoteId
        if (request.action === 'sendTransaction' && request.data.sourceAddress) {
          if (!feeQuoteId || !marginalFeeZats) throw new Error('Missing network fee quote.')
          assertRetryScope?.()
          const { fundingSource, sourceAddress, to, amount } = request.data
          const payment = await backgroundZcashWalletRuntime.estimatePayment(
            request.walletId,
            request.accountId,
            core,
            {
              type: 'ESTIMATE_ZCASH_TRANSFER_FEE',
              fundingSource,
              sourceAddress,
              to,
              amount,
              marginalFeeZats,
              feeQuoteId
            }
          )
          await getApprovalContext(requestId)
          if (
            !('feeQuote' in payment) ||
            !payment.quoteId ||
            payment.feeQuote.id !== feeQuoteId ||
            Number(payment.marginalFeeZats) !== marginalFeeZats
          ) {
            throw new Error('Network fee changed. Review the transaction again.')
          }
          if (selection.feeQuoteId) {
            request.paymentReview = {
              intent: 'payment',
              sourceAddress,
              max: false,
              quoteId: payment.quoteId,
              feeZats: payment.feeZats
            }
          }
          return {
            fee: payment.feeZats,
            marginalFeeZats: payment.marginalFeeZats,
            feeQuote: payment.feeQuote
          }
        }
        const fee =
          request.action === 'shieldFunds'
            ? await client.estimateShieldFee({
                accountIndex: account.derivationIndex,
                marginalFeeZats,
                feeQuoteId
              })
            : await client.estimateTransferFee({
                accountIndex: account.derivationIndex,
                to: request.data.to,
                value: safeBig(request.data.amount).times(1e8).toFixed(0),
                memo: request.data.memo,
                marginalFeeZats,
                feeQuoteId,
                fundingSource: request.data.fundingSource ?? 'shielded'
              })
        await getApprovalContext(requestId)
        return { fee: fee.feeZats, marginalFeeZats: fee.marginalFeeZats, feeQuote: fee.feeQuote }
      }
    )
  return request.data.sourceAddress
    ? backgroundZcashWalletRuntime.runPaymentQuoteWithCatchUp(estimate, (...scope) =>
        syncScheduler.runTransactionSettlement(...scope)
      )
    : estimate()
}
