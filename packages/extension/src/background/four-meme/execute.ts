import { marginalFeeForTier } from '@/core/zcash/fee-policy'
import { requireSuccessfulTransfer } from '@/core/zcash/transfer-result'
import { fourMemeKeyringTransaction } from '@/infrastructure/keyring/multichain/four-meme-key'
import { backgroundZcashWalletRuntime } from '../zcash-wallet-runtime'
import { fourMemeBuildDigest, type FourMemeMcaBuild, type FourMemeUnsignedTx } from './digest'
import { signFourMemeReceivingPayload } from './keyring'
import { createFourMemeBscRpc, type FourMemeBscRpc } from './bsc'
import { finalizeFourMemeOmniTrade } from './finalize'
import { FOUR_MEME_BSC_ZEC } from './origin'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import {
  ensureFourMemeGas,
  ensureFourMemeSignedGas,
  estimateFourMemeTransactionGasLimit,
  FOUR_MEME_ADD_BNB_HINT,
  isFourMemeInsufficientNativeFunds
} from './gas-estimate'
import type { FourMemeDirection } from './store'
import type { Network } from '@/types'

export type { FourMemeUnsignedTx }
export { fourMemeBuildDigest }

export interface FourMemeBuild {
  readonly quoteId: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly amount: string
  readonly digest: string
  readonly mca?: FourMemeMcaBuild
  readonly approve?: FourMemeUnsignedTx
  readonly transaction?: FourMemeUnsignedTx
  readonly typedDataJson?: string
  readonly omniTradeMessage?: string
  readonly zcashTransfer?: {
    readonly to: string
    readonly amount: string
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readTxValue(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return value.toString()
  return '0'
}

function readTx(value: unknown): FourMemeUnsignedTx | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  if (typeof record.to !== 'string' || typeof record.data !== 'string') return undefined
  return Object.freeze({
    to: record.to,
    data: record.data,
    value: readTxValue(record.value),
    ...(typeof record.from === 'string' ? { from: record.from } : {})
  })
}

export function parseFourMemeBuild(value: unknown): FourMemeBuild {
  const record = asRecord(value)
  if (!record) throw new Error('Shield build is invalid.')
  if (
    typeof record.quoteId !== 'string' ||
    (record.direction !== 'shield' && record.direction !== 'unshield') ||
    typeof record.referenceId !== 'string' ||
    typeof record.amount !== 'string' ||
    typeof record.digest !== 'string'
  ) {
    throw new Error('Shield build is invalid.')
  }
  const mca = asRecord(record.mca)
  const zcash = asRecord(record.zcashTransfer)
  return Object.freeze({
    quoteId: record.quoteId,
    direction: record.direction,
    referenceId: record.referenceId,
    amount: record.amount,
    digest: record.digest,
    ...(mca
      ? {
          mca: Object.freeze({
            required: mca.required === true,
            ...(typeof mca.messageToSign === 'string' ? { messageToSign: mca.messageToSign } : {}),
            ...(typeof mca.typedDataJson === 'string' ? { typedDataJson: mca.typedDataJson } : {}),
            ...(typeof mca.feeAmount === 'string' ? { feeAmount: mca.feeAmount } : {}),
            ...(typeof mca.feeTokenId === 'string' ? { feeTokenId: mca.feeTokenId } : {}),
            ...(typeof mca.identityKey === 'string' ? { identityKey: mca.identityKey } : {})
          })
        }
      : {}),
    ...(readTx(record.approve) ? { approve: readTx(record.approve) } : {}),
    ...(readTx(record.transaction) ? { transaction: readTx(record.transaction) } : {}),
    ...(typeof record.typedDataJson === 'string' ? { typedDataJson: record.typedDataJson } : {}),
    ...(typeof record.omniTradeMessage === 'string'
      ? { omniTradeMessage: record.omniTradeMessage }
      : {}),
    ...(zcash && typeof zcash.to === 'string' && typeof zcash.amount === 'string'
      ? { zcashTransfer: Object.freeze({ to: zcash.to, amount: zcash.amount }) }
      : {})
  })
}

function assertReceivingTx(tx: FourMemeUnsignedTx, receiving: string, label: string): void {
  if (tx.from && tx.from.toLowerCase() !== receiving.toLowerCase()) {
    throw new Error(`Shield ${label} sender does not match the locked receiving address.`)
  }
}

async function fillAndSignTransaction(input: {
  rpc: FourMemeBscRpc
  network: Network
  keyDomainId: string
  accountIndex: number
  addressIndex: number
  from: string
  tx: FourMemeUnsignedTx
  preceding?: FourMemeUnsignedTx
  direction: FourMemeDirection
  referenceId: string
  requestId: string
  onStatus?: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<string> {
  const nonce = await input.rpc.getTransactionCount(input.from, 'pending')
  const gasPrice = await input.rpc.getGasPrice()
  let gasLimit: bigint
  try {
    gasLimit = await estimateFourMemeTransactionGasLimit(
      input.rpc,
      input.from,
      input.tx,
      input.preceding
    )
  } catch (error) {
    if (isFourMemeInsufficientNativeFunds(error)) {
      throw new Error(FOUR_MEME_ADD_BNB_HINT)
    }
    throw error
  }
  // Broadcast checks gasLimit * gasPrice + value, so top up against that signed cost.
  await ensureFourMemeSignedGas({
    rpc: input.rpc,
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountIndex: input.accountIndex,
    addressIndex: input.addressIndex,
    address: input.from,
    direction: input.direction,
    referenceId: input.referenceId,
    requestId: input.requestId,
    stage: 'execute',
    transaction: input.tx,
    preceding: input.preceding,
    gasLimit,
    gasPrice: BigInt(gasPrice),
    onStatus: async status => {
      await input.onStatus?.(status)
    }
  })
  const signed = await signFourMemeReceivingPayload({
    keyDomainId: input.keyDomainId,
    accountIndex: input.accountIndex,
    addressIndex: input.addressIndex,
    kind: 'transaction',
    transaction: fourMemeKeyringTransaction({
      nonce,
      gas: gasLimit.toString(),
      gasPrice,
      to: input.tx.to,
      data: input.tx.data,
      value: input.tx.value
    })
  })
  if (!signed.signedTransaction) throw new Error('Four.meme transaction signing failed')
  return signed.signedTransaction
}

async function waitForReceipt(rpc: FourMemeBscRpc, hash: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const receipt = await rpc.requestDAppRead('eth_getTransactionReceipt', [hash])
    if (receipt && typeof receipt === 'object') {
      const status = (receipt as { status?: unknown }).status
      if (status === '0x1' || status === '1' || status === 1) return
      throw new Error('The BNB Chain transaction failed.')
    }
    await new Promise(resolve => setTimeout(resolve, 2_000))
  }
  throw new Error('The BNB Chain transaction was not confirmed.')
}

function receivingTransactions(
  direction: FourMemeDirection,
  approve: FourMemeUnsignedTx | undefined,
  transaction: FourMemeUnsignedTx | undefined
): FourMemeUnsignedTx[] {
  const transactions: FourMemeUnsignedTx[] = []
  if (approve && direction === 'shield') transactions.push(approve)
  // Unshield spends shielded ZEC. The receiving address does not broadcast the source transfer.
  if (transaction && direction === 'shield') transactions.push(transaction)
  return transactions
}

async function signAndBroadcastReceivingTx(input: {
  rpc: FourMemeBscRpc
  network: Network
  keyDomainId: string
  accountIndex: number
  addressIndex: number
  receivingAddress: string
  tx: FourMemeUnsignedTx
  preceding?: FourMemeUnsignedTx
  direction: FourMemeDirection
  referenceId: string
  requestId: string
  label: string
  onStatus?: (status: 'awaiting-gas' | 'funding-gas') => Promise<void>
}): Promise<string> {
  assertReceivingTx(input.tx, input.receivingAddress, input.label)
  const signed = await fillAndSignTransaction({
    rpc: input.rpc,
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountIndex: input.accountIndex,
    addressIndex: input.addressIndex,
    from: input.receivingAddress,
    tx: input.tx,
    preceding: input.preceding,
    direction: input.direction,
    referenceId: input.referenceId,
    requestId: input.requestId,
    onStatus: input.onStatus
  })
  let hash: string
  try {
    hash = await input.rpc.broadcastRawTransaction(signed)
  } catch (error) {
    if (isFourMemeInsufficientNativeFunds(error)) {
      throw new Error(FOUR_MEME_ADD_BNB_HINT)
    }
    throw error
  }
  await waitForReceipt(input.rpc, hash)
  return hash
}

async function sendShieldedUnshield(input: {
  keyDomainId: string
  accountId: string
  accountIndex: number
  to: string
  amount: string
}): Promise<string> {
  const core = await backgroundZcashWalletRuntime.getWalletCore(input.keyDomainId, input.accountId)
  const feeQuote = await core.getFeeQuote()
  // The quote stores the base rate. Transfers must use the approved standard tier.
  const marginalFeeZats = marginalFeeForTier('standard', feeQuote.standardMarginalFeeZats)
  const estimate = await core.estimateTransferFee(
    input.to,
    input.amount,
    undefined,
    marginalFeeZats,
    'shielded',
    undefined,
    feeQuote.id
  )
  const result = await core.sendTransaction(
    {
      to: input.to,
      amount: input.amount,
      fundingSource: 'shielded',
      marginalFeeZats,
      feeQuoteId: feeQuote.id
    },
    estimate.feeZats,
    undefined,
    input.accountIndex,
    undefined,
    false
  )
  return requireSuccessfulTransfer(result).txHash
}

export async function executeFourMemeBuild(input: {
  readonly build: FourMemeBuild
  readonly requestId: string
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
  readonly accountIndex: number
  readonly addressIndex: number
  readonly receivingAddress: string
  readonly shieldedAddress: string
  readonly onStatus?: (
    status: 'awaiting-gas' | 'funding-gas' | 'setting-up-account' | 'bridging'
  ) => Promise<void>
}): Promise<{ transactionHash?: string; depositAddress?: string }> {
  const rpc = createFourMemeBscRpc()
  await rpc.assertExpectedChain()
  if (input.build.mca?.required) {
    throw new Error('MCA account is required.')
  }

  let approve = input.build.approve
  let transaction = input.build.transaction
  let zcashTransfer = input.build.zcashTransfer
  let depositAddress = input.build.zcashTransfer?.to
  if (input.build.omniTradeMessage) {
    const signed = await signFourMemeReceivingPayload({
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
      kind: 'message',
      message: input.build.omniTradeMessage
    })
    if (!signed.signature) throw new Error('Four.meme signing failed')
    // The keyring returns the address of the key that signed. Recovering it here
    // would dynamic-import secp256k1, which service workers reject.
    if (signed.address.toLowerCase() !== input.receivingAddress.toLowerCase()) {
      throw new Error('Four.meme signing failed')
    }
    const finalized = await finalizeFourMemeOmniTrade({
      signature: signed.signature,
      messageToSign: input.build.omniTradeMessage,
      amount: input.build.amount
    })
    // Privacy Mode finalize must replace the unsigned bridge template. Falling back
    // would broadcast an empty MCA signature slot.
    if (input.build.direction === 'shield' && !finalized.transaction) {
      throw new Error('Privacy Mode execution failed.')
    }
    // Unshield source settlement is a shielded Zcash deposit, not a receiving-address call.
    if (input.build.direction === 'unshield' && !finalized.zcashTransfer) {
      throw new Error('Privacy Mode finalize did not return a Zcash deposit.')
    }
    approve = finalized.approve ?? approve
    transaction = input.build.direction === 'shield' ? finalized.transaction : undefined
    zcashTransfer = finalized.zcashTransfer ?? zcashTransfer
    // Report uses the deposit address returned by finalize.
    depositAddress = finalized.depositAddress ?? zcashTransfer?.to ?? depositAddress
  }

  const transactions = receivingTransactions(input.build.direction, approve, transaction)
  if (transactions.length > 0) {
    await ensureFourMemeGas({
      rpc,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
      address: input.receivingAddress,
      direction: input.build.direction,
      referenceId: input.build.referenceId,
      requestId: input.requestId,
      stage: 'execute',
      transactions,
      onStatus: async status => {
        await input.onStatus?.(status)
      }
    })
  }

  await input.onStatus?.('bridging')

  let transactionHash: string | undefined
  if (approve && input.build.direction === 'shield') {
    if (approve.to.toLowerCase() !== FOUR_MEME_BSC_ZEC) {
      throw new Error('Shield approve token does not match Binance-Peg ZEC.')
    }
    transactionHash = await signAndBroadcastReceivingTx({
      rpc,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
      receivingAddress: input.receivingAddress,
      tx: approve,
      direction: input.build.direction,
      referenceId: input.build.referenceId,
      requestId: input.requestId,
      label: 'approve',
      onStatus: async status => {
        await input.onStatus?.(status)
      }
    })
  }

  if (transaction && input.build.direction === 'shield') {
    // Approval spends gas first. Recheck with the same signed limit used at broadcast.
    const gasPrice = BigInt(await rpc.getGasPrice())
    const gasLimit = await estimateFourMemeTransactionGasLimit(
      rpc,
      input.receivingAddress,
      transaction,
      approve
    )
    await ensureFourMemeSignedGas({
      rpc,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
      address: input.receivingAddress,
      direction: input.build.direction,
      referenceId: input.build.referenceId,
      requestId: input.requestId,
      stage: 'execute',
      transaction,
      preceding: approve,
      gasLimit,
      gasPrice,
      onStatus: async status => {
        await input.onStatus?.(status)
      }
    })
    transactionHash = await signAndBroadcastReceivingTx({
      rpc,
      network: input.network,
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
      receivingAddress: input.receivingAddress,
      tx: transaction,
      preceding: approve,
      direction: input.build.direction,
      referenceId: input.build.referenceId,
      requestId: input.requestId,
      label: 'transaction',
      onStatus: async status => {
        await input.onStatus?.(status)
      }
    })
  }

  if (input.build.typedDataJson && input.build.direction === 'shield') {
    await signFourMemeReceivingPayload({
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex,
      addressIndex: input.addressIndex,
      kind: 'typed-data',
      typedDataJson: input.build.typedDataJson
    })
  }

  if (input.build.direction === 'unshield') {
    if (!zcashTransfer) {
      throw new Error('Privacy Mode finalize did not return a Zcash deposit.')
    }
    if (zcashTransfer.amount !== input.build.amount) {
      throw new Error('Shield amount does not match the approved build.')
    }
    if (!isZcashPaymentAddress(zcashTransfer.to, 'mainnet')) {
      throw new Error('Privacy Mode deposit address is invalid.')
    }
    transactionHash = await sendShieldedUnshield({
      keyDomainId: input.keyDomainId,
      accountId: input.accountId,
      accountIndex: input.accountIndex,
      to: zcashTransfer.to,
      amount: zcashTransfer.amount
    })
  }

  return {
    ...(transactionHash ? { transactionHash } : {}),
    ...(depositAddress ? { depositAddress } : {})
  }
}
