import type { TaskPeaScope } from '@/core/accounts/task-pea'
import type { NativeZecIntentsSwapReview } from '@/core/services/native-zec-intents-swap'
import { zatsToZec } from '@/core/services/native-zec-intents-swap'
import type { SwapStatus } from '@/core/services/intents-api'
import type { TaskFundingAsset } from '@/core/services/task-funding'
import type { QuoteBinding, SendTransactionParams } from '@/types/wallet'
import type {
  TaskFundingZcashPort,
  TaskFundingZcashQuote,
  TaskFundingZcashStatus
} from './task-funding-loop'

/** The active Zcash account, which must be the account the task belongs to. */
export interface TaskZcashAccount {
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly accountKey: string
  // Where 1Click refunds ZEC it cannot swap: the account's own shielded address.
  readonly shieldedAddress: string
}

export interface TaskZcashFee {
  readonly feeZats: string
  readonly marginalFeeZats: number
  readonly feeQuoteId: string
  readonly expiresAt: number
}

export interface TaskZcashCompletion {
  readonly txHash?: string
  readonly error?: string
  readonly completionPending?: boolean
}

export interface TaskZcashFundingDeps {
  readonly readAccount: () => Promise<TaskZcashAccount | null>
  readonly prepareSwap: (
    input: Parameters<TaskZcashFundingCoordinator['prepare']>[0]
  ) => Promise<NativeZecIntentsSwapReview>
  readonly getSwap: (quoteId: string) => Promise<NativeZecIntentsSwapReview>
  // The fee for sending this much shielded ZEC to this address, at the standard tier.
  readonly estimateFee: (
    account: TaskZcashAccount,
    to: string,
    amountZats: string
  ) => Promise<TaskZcashFee>
  // Records the pending swap in the account's activity; resolves with its transaction id.
  readonly addTransaction: (
    account: TaskZcashAccount,
    review: NativeZecIntentsSwapReview,
    feeZec: string
  ) => Promise<string>
  // Runs the wallet's background Zcash send for that record, as the Swap page does.
  readonly send: (
    account: TaskZcashAccount,
    transactionId: string,
    params: SendTransactionParams,
    fee: TaskZcashFee
  ) => Promise<void>
  // How the send ended, as its page would hear it; listen before sending.
  readonly observeCompletion: (
    account: TaskZcashAccount,
    transactionId: string,
    listener: (result: TaskZcashCompletion) => void
  ) => () => void
  readonly readStatus: (
    binding: QuoteBinding,
    account: TaskZcashAccount
  ) => Promise<SwapStatus | null>
  // Whether the Zcash transaction that paid this deposit address expired before it was mined.
  readonly sendExpired: (account: TaskZcashAccount, depositAddress: string) => Promise<boolean>
  readonly now?: () => number
}

type TaskZcashFundingCoordinator = {
  prepare(input: {
    network: 'mainnet' | 'testnet'
    walletId: string
    accountId: string
    amountZats: string
    destination: { chainId: string; assetId: string; protocolAssetId: string; recipient: string }
    refundAddress: string
    recipientType: 'DESTINATION_CHAIN'
    fundingSource: 'shielded'
    slippageBps: number
  }): Promise<NativeZecIntentsSwapReview>
}

const NOT_SENT =
  'The Zcash transaction was not sent. Check that your shielded ZEC is synced and covers the amount and the fee.'

/**
 * Pays task addresses from the active account's shielded ZEC: a 1Click swap into the task chain's
 * native coin, sent straight to the address. The send goes through the wallet's own background
 * Zcash send, so it shows in the account's activity like a swap from the Swap page.
 */
export function createTaskZcashFundingPort(deps: TaskZcashFundingDeps): TaskFundingZcashPort {
  const now = deps.now ?? Date.now
  // The fee each quote was shown with, so the send never pays more than the user approved.
  const fees = new Map<string, TaskZcashFee>()

  const requireAccount = async (scope: TaskPeaScope): Promise<TaskZcashAccount> => {
    const account = await deps.readAccount()
    if (
      !account ||
      account.network !== scope.network ||
      account.walletId !== scope.keyDomainId ||
      account.accountId !== scope.accountId
    ) {
      throw new Error(
        'Switch Noir Wallet to the account that owns this task to use its Zcash funds'
      )
    }
    return account
  }

  return {
    async quote(input): Promise<TaskFundingZcashQuote> {
      const account = await requireAccount(input.scope)
      const destination: TaskFundingAsset = input.destination
      const review = await deps.prepareSwap({
        network: account.network,
        walletId: account.walletId,
        accountId: account.accountId,
        amountZats: input.amountRaw,
        destination: {
          chainId: destination.assetId.split('/')[0]!,
          assetId: destination.assetId,
          protocolAssetId: destination.protocolAssetId,
          recipient: input.recipient
        },
        refundAddress: account.shieldedAddress,
        recipientType: 'DESTINATION_CHAIN',
        fundingSource: 'shielded',
        slippageBps: input.slippageBps
      })
      if (
        review.amountZats !== input.amountRaw ||
        review.destination.recipient !== input.recipient ||
        review.destination.assetId !== destination.assetId ||
        review.destinationDecimals !== destination.decimals
      ) {
        throw new Error('Zcash funding quote does not match the request')
      }
      const fee = await deps.estimateFee(account, review.depositAddress, review.amountZats)
      fees.set(review.quoteId, fee)
      return Object.freeze({
        quoteId: review.quoteId,
        amountRaw: review.amountZats,
        expectedOutputRaw: review.expectedOutputRaw,
        minimumOutputRaw: review.minimumOutputRaw,
        expiresAt: review.expiresAt,
        feeRaw: fee.feeZats
      })
    },

    async send(scope, quoteId): Promise<void> {
      const account = await requireAccount(scope)
      const approved = fees.get(quoteId)
      if (!approved) throw new Error('The Zcash funding quote is unavailable; review it again')
      fees.delete(quoteId)
      const review = await deps.getSwap(quoteId)
      if (review.expiresAt <= now())
        throw new Error('The Zcash funding quote expired; review it again')
      // A fee quote lives a short while; a fresh one may not cost more than the one approved.
      const fee =
        approved.expiresAt > now()
          ? approved
          : await deps.estimateFee(account, review.depositAddress, review.amountZats)
      if (BigInt(fee.feeZats) > BigInt(approved.feeZats)) {
        throw new Error('The Zcash network fee went up; review the funding again')
      }
      const transactionId = await deps.addTransaction(account, review, zatsToZec(fee.feeZats))
      let completion: TaskZcashCompletion | null = null
      const stop = deps.observeCompletion(account, transactionId, result => {
        completion = result
      })
      try {
        await deps.send(
          account,
          transactionId,
          {
            to: review.depositAddress,
            amount: review.amountZec,
            memo: '',
            fundingSource: 'shielded'
          },
          fee
        )
      } finally {
        stop()
      }
      const result = completion as TaskZcashCompletion | null
      // A send still settling may have gone out; only a known failure means nothing moved.
      if (result && !result.txHash && !result.completionPending) {
        throw new Error(result.error ? `${NOT_SENT} ${result.error}` : NOT_SENT)
      }
    },

    async status(scope, quoteId): Promise<TaskFundingZcashStatus> {
      const account = await requireAccount(scope)
      const review = await deps.getSwap(quoteId)
      const status = await deps.readStatus(review.quoteBinding, account)
      const state: TaskFundingZcashStatus['state'] =
        status?.status === 'SUCCESS'
          ? 'success'
          : status?.status === 'REFUNDED'
            ? 'refunded'
            : status?.status === 'FAILED'
              ? 'failed'
              : // Only while 1Click has seen no deposit: a swap it works on is never given up here.
                status?.status === 'PENDING_DEPOSIT' &&
                  (await deps.sendExpired(account, review.depositAddress))
                ? 'expired'
                : 'pending'
      const destinationHash = status?.swapDetails?.destinationChainTxHashes?.[0]?.hash
      return Object.freeze({
        state,
        expiresAt: review.expiresAt,
        ...(destinationHash && /^0x[0-9a-fA-F]{64}$/.test(destinationHash)
          ? { destinationHash: destinationHash.toLowerCase() }
          : {})
      })
    }
  }
}
