import manifest from '../../lib/wasm-pkg/wasm-integrity.json' with { type: 'json' }
import type { Network, Transaction, TransactionDetail } from '../../types/wallet'
import { ZEC_DECIMALS } from '../../config/wallet.ts'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '../../lib/number-format.ts'
import { normalizeTxHash } from '../../lib/tx-history-dedup.ts'
import { resolveMinedTransactionStatus } from '../../lib/transaction-status.ts'
import { mapWithConcurrency } from '../../lib/zcash-node-rpc.ts'
import type {
  BonsaiDiscoveredReceiver,
  BonsaiDiscovery
} from '../../lib/wasm-pkg/zcash_wallet_wasm'

type BonsaiCheckpoint = Pick<BonsaiDiscovery, 'height' | 'blockHash'>

export function bonsaiTransactionId(txHash: string, outputIndex?: number): string {
  return `wasm_bonsai_${txHash}${outputIndex === undefined ? '' : `:output:${outputIndex}`}`
}

export async function projectBonsaiHistory(
  receivers: readonly Pick<BonsaiDiscoveredReceiver, 'address' | 'history'>[],
  tip: number,
  network: Network,
  blockTime: (height: number) => Promise<number>,
  existing: readonly TransactionDetail[]
): Promise<TransactionDetail[]> {
  const payments = new Map<
    string,
    {
      height: number
      delta: bigint
      fee: bigint
      from: Set<string>
      to: Map<string, { index: number; value: bigint }>
    }
  >()
  for (const { address, history } of receivers) {
    for (const { txid, minedHeight, received, spent, feeZats } of history) {
      const payment = payments.get(txid) ?? {
        height: minedHeight,
        delta: 0n,
        fee: 0n,
        from: new Set<string>(),
        to: new Map<string, { index: number; value: bigint }>()
      }
      if (spent.length) payment.from.add(address)
      if (feeZats) payment.fee = BigInt(feeZats)
      for (const input of spent) payment.delta -= BigInt(input.valueZats)
      for (const output of received) {
        const value = BigInt(output.valueZats)
        payment.delta += value
        const credit = payment.to.get(address) ?? { index: output.outputIndex, value: 0n }
        credit.value += value
        payment.to.set(address, credit)
      }
      payments.set(txid, payment)
    }
  }
  const timestamps = new Map<number, number>()
  for (const { txHash, blockHeight, timestamp } of existing) {
    if (blockHeight && timestamp && payments.get(txHash)?.height === blockHeight) {
      timestamps.set(blockHeight, timestamp)
    }
  }
  const missing = new Set(Array.from(payments.values(), payment => payment.height))
  await mapWithConcurrency(
    [...missing].filter(height => !timestamps.has(height)),
    4,
    async height => {
      const seconds = await blockTime(height).catch(() => undefined)
      if (seconds) timestamps.set(height, seconds * 1000)
    }
  )
  const transactions: TransactionDetail[] = []
  for (const [txHash, { height, delta, fee, from, to }] of payments) {
    if (delta === 0n) continue
    const debit = delta < 0n
    const type = debit ? 'send' : 'receive'
    const row: TransactionDetail = {
      id: bonsaiTransactionId(txHash),
      txHash,
      network,
      type,
      fromType: 'bonsai',
      amount: formatBaseUnitDecimalAmount(debit ? -delta - fee : delta, ZEC_DECIMALS),
      fee: debit && fee ? formatBaseUnitDecimalAmount(fee, ZEC_DECIMALS) : '',
      from: from.size === 1 ? [...from][0] : '',
      to: !debit && to.size === 1 ? [...to.keys()][0] : '',
      timestamp: timestamps.get(height) ?? 0,
      blockHeight: height,
      ...resolveMinedTransactionStatus('mined', height, tip)
    }
    if (from.size || to.size <= 1) transactions.push(row)
    else {
      for (const [address, { index, value }] of to) {
        transactions.push({
          ...row,
          id: bonsaiTransactionId(txHash, index),
          to: address,
          amount: formatBaseUnitDecimalAmount(value, ZEC_DECIMALS)
        })
      }
    }
  }
  return transactions
}

export function supportsBonsaiDiscovery(network: Network): boolean {
  return manifest.capabilities.includes(`zcash.bonsai.${network}`)
}

type BonsaiBalance = {
  confirmedZats: string
  pendingZats: string
}

type BonsaiReceiverProjection = Pick<BonsaiDiscoveredReceiver, 'index' | 'address'> & BonsaiBalance

export type BonsaiAccountProjection = BonsaiBalance & {
  defaultAddress: string
  receivers: BonsaiReceiverProjection[]
}

export function applyPendingBonsaiSpends(
  account: BonsaiAccountProjection,
  transactions: readonly Transaction[],
  scanned: readonly Pick<BonsaiDiscoveredReceiver, 'history'>[] = []
): BonsaiAccountProjection {
  const pending = new Map<string, { address: string; debit: bigint }>()
  for (const tx of transactions) {
    if (
      tx.fromType === 'bonsai' &&
      tx.nu8 &&
      tx.txHash &&
      !tx.submissionUnknown &&
      (tx.status === 'pending' || tx.status === 'confirming')
    ) {
      pending.set(normalizeTxHash(tx.txHash), {
        address: tx.from,
        debit: BigInt(parseDisplayUnitAmount(tx.amount, ZEC_DECIMALS)) + BigInt(tx.nu8.feeZats)
      })
    }
  }
  if (!pending.size) return account
  for (const receiver of scanned) {
    for (const entry of receiver.history) pending.delete(normalizeTxHash(entry.txid))
  }
  if (!pending.size) return account
  const receivers = [...account.receivers]
  let total = BigInt(account.confirmedZats)
  for (const { address, debit } of pending.values()) {
    const index = receivers.findIndex(receiver => receiver.address === address)
    if (index < 0) continue
    const receiver = receivers[index]
    const available = BigInt(receiver.confirmedZats)
    const reserved = debit < available ? debit : available
    total -= reserved
    receivers[index] = { ...receiver, confirmedZats: (available - reserved).toString() }
  }
  return { ...account, receivers, confirmedZats: total.toString() }
}

export function findBonsaiReceiverIndex(
  account: BonsaiAccountProjection | undefined,
  sourceAddress: string
): number | undefined {
  if (!account || !sourceAddress) return undefined
  return sourceAddress === account.defaultAddress
    ? 0
    : account.receivers.find(receiver => receiver.address === sourceAddress)?.index
}

export function getBonsaiReceiverIndex(
  account: BonsaiAccountProjection | undefined,
  sourceAddress: string
): number {
  const index = findBonsaiReceiverIndex(account, sourceAddress)
  if (index === undefined) throw new Error('Select a Quantum-Safe address from this account.')
  return index
}

export async function discoverBonsaiAccount(
  getPage: (startIndex: number, checkpoint?: BonsaiCheckpoint) => Promise<BonsaiDiscovery>,
  canApply: () => boolean,
  confirmations: number
): Promise<BonsaiAccountProjection | undefined> {
  if (!Number.isSafeInteger(confirmations) || confirmations < 1) {
    throw new Error('Invalid Bonsai confirmation depth')
  }

  let startIndex = 0
  let checkpoint: BonsaiCheckpoint | undefined
  let defaultAddress: string | undefined
  let confirmedZats = 0n
  let pendingZats = 0n
  const receivers: BonsaiReceiverProjection[] = []
  const seenOutputs = new Set<string>()

  while (canApply()) {
    let page: BonsaiDiscovery
    try {
      page = await getPage(startIndex, checkpoint)
    } catch (error) {
      if (!canApply()) return undefined
      throw error
    }
    if (!canApply()) return undefined

    const { height, blockHash, nextReceiverIndex } = page
    if (checkpoint && (height !== checkpoint.height || blockHash !== checkpoint.blockHash)) {
      const error = new Error('Bonsai discovery checkpoint changed')
      error.name = 'BonsaiDiscoveryReorg'
      throw error
    }

    for (const { index, address, utxos, history } of page.receivers) {
      if (index === 0) defaultAddress = address
      if (utxos.length === 0 && history.length === 0) continue

      let receiverConfirmed = 0n
      let receiverPending = 0n
      for (const { txid, outputIndex, valueZats, minedHeight } of utxos) {
        const outpoint = `${txid}:${outputIndex}`
        if (seenOutputs.has(outpoint)) continue
        seenOutputs.add(outpoint)

        const value = BigInt(valueZats)
        if (minedHeight > 0 && height - minedHeight + 1 >= confirmations) {
          receiverConfirmed += value
        } else {
          receiverPending += value
        }
      }
      confirmedZats += receiverConfirmed
      pendingZats += receiverPending
      receivers.push({
        index,
        address,
        confirmedZats: receiverConfirmed.toString(),
        pendingZats: receiverPending.toString()
      })
    }

    if (nextReceiverIndex === undefined) {
      if (!defaultAddress) throw new Error('Bonsai discovery omitted the default receiver')
      return {
        defaultAddress,
        receivers,
        confirmedZats: confirmedZats.toString(),
        pendingZats: pendingZats.toString()
      }
    }
    if (!Number.isSafeInteger(nextReceiverIndex) || nextReceiverIndex <= startIndex) {
      throw new Error('Bonsai discovery cursor did not advance')
    }
    startIndex = nextReceiverIndex
    checkpoint = { height, blockHash }
  }

  return undefined
}
