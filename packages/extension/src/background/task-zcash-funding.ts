import type { NativeZecIntentsSwapReview } from '@/core/services/native-zec-intents-swap'
import { zatsToZec } from '@/core/services/native-zec-intents-swap'
import type { SwapStatus } from '@/core/services/intents-api'
import type { TaskFundingAsset } from '@/core/services/task-funding'
import type { QuoteBinding, SendTransactionParams } from '@/types/wallet'
import type {
  TaskFundingZcashPort,
  TaskFundingZcashQuote,
  TaskFundingZcashStatus,
  ZcashFundingScope
} from './task-funding-loop'

/** The active Zcash account, which must be the account the task belongs to. */
export interface TaskZcashAccount {
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly accountKey: string
  // Where 1Click refunds ZEC it cannot swap: the account's own shielded address.
  readonly shieldedAddress: string
  readonly transparentAddress: string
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
  readonly wasClaimed: (quoteId: string) => Promise<boolean>
  readonly cancelSwap?: (quoteId: string) => Promise<unknown>
  // 1Click publishes the refund address of a payment, so a payment gets one of its own.
  readonly createRefundAddress?: (account: TaskZcashAccount) => Promise<string>
  readonly estimateFee: (
    account: TaskZcashAccount,
    to: string,
    amountZats: string,
    source: ZcashPaymentSource
  ) => Promise<TaskZcashFee>
  readonly readBalances: (account: TaskZcashAccount) => ZcashBalances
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
  // Tells 1Click about the payment, which spares it the time to find it.
  readonly announceDeposit?: (review: NativeZecIntentsSwapReview, txHash: string) => Promise<void>
  readonly readStatus: (
    binding: QuoteBinding,
    account: TaskZcashAccount
  ) => Promise<SwapStatus | null>
  readonly now?: () => number
}

type TaskZcashFundingCoordinator = {
  prepare(input: {
    network: 'mainnet' | 'testnet'
    walletId: string
    accountId: string
    amountZats?: string
    exactOutputRaw?: string
    destination: { chainId: string; assetId: string; protocolAssetId: string; recipient: string }
    refundAddress: string
    recipientType: 'DESTINATION_CHAIN'
    fundingSource: ZcashPaymentSource
    slippageBps: number
  }): Promise<NativeZecIntentsSwapReview>
}

export type ZcashPaymentSource = 'shielded' | 'transparent'

export type ZcashBalances = Readonly<Record<ZcashPaymentSource, string>>

export class InsufficientZecError extends Error {
  constructor(readonly requiredZats: string | null) {
    super('Not enough ZEC for this payment')
    this.name = 'InsufficientZecError'
  }
}

/** The send failed before anything reached the Zcash network. */
export class ZecNotSentError extends Error {}

export interface ZcashFundingPort extends TaskFundingZcashPort {
  quote(
    input: Parameters<TaskFundingZcashPort['quote']>[0] & Readonly<{ source?: ZcashPaymentSource }>
  ): Promise<TaskFundingZcashQuote>
  balances(scope: ZcashFundingScope): Promise<ZcashBalances>
  wasSent(scope: ZcashFundingScope, quoteId: string): Promise<boolean>
  discard(quoteId: string): Promise<void>
}

const NOT_SENT =
  'The Zcash transaction was not sent. Check that your ZEC is synced and covers the amount and the fee.'

/**
 * Pays task addresses from the active account's shielded ZEC: a 1Click swap into the task chain's
 * native coin, sent straight to the address. The send goes through the wallet's own background
 * Zcash send, so it shows in the account's activity like a swap from the Swap page.
 */
export function createTaskZcashFundingPort(deps: TaskZcashFundingDeps): ZcashFundingPort {
  const now = deps.now ?? Date.now
  // The fee each quote was shown with, so the send never pays more than the user approved.
  const fees = new Map<string, TaskZcashFee>()
  // The unused refund address of each account: a rejected quote leaves it for the next one.
  const refundAddresses = new Map<string, string>()

  const refundAddressFor = async (account: TaskZcashAccount): Promise<string> => {
    const known = refundAddresses.get(account.accountKey)
    if (known || !deps.createRefundAddress) return known ?? account.shieldedAddress
    const created = await deps.createRefundAddress(account)
    refundAddresses.set(account.accountKey, created)
    return created
  }

  const requireAccount = async (scope: ZcashFundingScope): Promise<TaskZcashAccount> => {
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

  const quoteFee = async (
    account: TaskZcashAccount,
    review: NativeZecIntentsSwapReview,
    source: ZcashPaymentSource
  ) => {
    try {
      return await deps.estimateFee(account, review.depositAddress, review.amountZats, source)
    } catch (error) {
      if (BigInt(deps.readBalances(account)[source]) <= BigInt(review.amountZats)) {
        throw new InsufficientZecError(review.amountZats)
      }
      throw error
    }
  }

  return {
    async quote(input): Promise<TaskFundingZcashQuote> {
      const account = await requireAccount(input.scope)
      const source = input.source ?? 'shielded'
      const destination: TaskFundingAsset = input.destination
      const review = await deps.prepareSwap({
        network: account.network,
        walletId: account.walletId,
        accountId: account.accountId,
        ...('exactOutputRaw' in input
          ? { exactOutputRaw: input.exactOutputRaw }
          : { amountZats: input.amountRaw }),
        destination: {
          chainId: destination.assetId.split('/')[0]!,
          assetId: destination.assetId,
          protocolAssetId: destination.protocolAssetId,
          recipient: input.recipient
        },
        refundAddress:
          source === 'transparent'
            ? account.transparentAddress
            : input.source
              ? await refundAddressFor(account)
              : account.shieldedAddress,
        recipientType: 'DESTINATION_CHAIN',
        fundingSource: source,
        slippageBps: input.slippageBps
      })
      if (
        ('exactOutputRaw' in input
          ? review.minimumOutputRaw !== input.exactOutputRaw
          : review.amountZats !== input.amountRaw) ||
        review.destination.recipient !== input.recipient ||
        review.destination.assetId !== destination.assetId ||
        review.destinationDecimals !== destination.decimals
      ) {
        throw new Error('Zcash funding quote does not match the request')
      }
      const fee = await quoteFee(account, review, source).catch(async error => {
        await deps.cancelSwap?.(review.quoteId).catch(() => {})
        throw error
      })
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
      if (!approved)
        throw new ZecNotSentError('The Zcash funding quote is unavailable; review it again')
      fees.delete(quoteId)
      const review = await deps.getSwap(quoteId)
      if (review.expiresAt <= now())
        throw new ZecNotSentError('The Zcash funding quote expired; review it again')
      const source: ZcashPaymentSource =
        review.fundingSource === 'transparent' ? 'transparent' : 'shielded'
      // A fee quote lives a short while; a fresh one may not cost more than the one approved.
      const fee =
        approved.expiresAt > now()
          ? approved
          : await deps.estimateFee(account, review.depositAddress, review.amountZats, source)
      if (BigInt(fee.feeZats) > BigInt(approved.feeZats)) {
        throw new ZecNotSentError('The Zcash network fee went up; review the funding again')
      }
      refundAddresses.delete(account.accountKey)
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
            fundingSource: source
          },
          fee
        )
      } finally {
        stop()
      }
      const result = completion as TaskZcashCompletion | null
      // A send still settling may have gone out; only a known failure means nothing moved.
      if (result && !result.txHash && !result.completionPending) {
        throw new ZecNotSentError(result.error ? `${NOT_SENT} ${result.error}` : NOT_SENT)
      }
      if (result?.txHash) void deps.announceDeposit?.(review, result.txHash).catch(() => {})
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
              : 'pending'
      const destinationHash = status?.swapDetails?.destinationChainTxHashes?.[0]?.hash
      return Object.freeze({
        state,
        expiresAt: review.expiresAt,
        ...(status ? {} : { unread: true as const }),
        ...(status?.status === 'KNOWN_DEPOSIT_TX' ? { seen: true as const } : {}),
        ...(status?.status === 'PROCESSING' ? { swapping: true as const } : {}),
        ...(destinationHash && /^0x[0-9a-fA-F]{64}$/.test(destinationHash)
          ? { destinationHash: destinationHash.toLowerCase() }
          : {})
      })
    },

    async balances(scope) {
      return deps.readBalances(await requireAccount(scope))
    },

    async wasSent(scope, quoteId) {
      await requireAccount(scope)
      return deps.wasClaimed(quoteId)
    },

    async discard(quoteId) {
      fees.delete(quoteId)
      await deps.cancelSwap?.(quoteId)
    }
  }
}
