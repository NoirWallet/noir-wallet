import type { Network, Transaction, TransactionDetail } from '../../types/wallet'
import { ZEC_DECIMALS } from '../../config/wallet.ts'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '../../lib/number-format.ts'
import { resolveMinedTransactionStatus } from '../../lib/transaction-status.ts'
import { mapWithConcurrency } from '../../lib/async-utils.ts'

export interface BonsaiReceiverBalance {
  totalBalance: string
  spendableBalance: string
  pendingBalance: string
}

interface BonsaiDiscoveredReceiver {
  index: number
  address: string
  balance: BonsaiReceiverBalance
  history: Array<{
    txid: string
    minedHeight: number
    feeZats?: string
    received: Array<{ outputIndex: number; valueZats: string }>
    spent: Array<{ valueZats: string }>
  }>
}

export interface BonsaiDiscoveryCheckpoint {
  height: number
  blockHash: string
}

export interface BonsaiDiscovery extends BonsaiDiscoveryCheckpoint {
  receivers: BonsaiDiscoveredReceiver[]
  nextReceiverIndex: number | undefined
}

export interface BonsaiTransferQuote {
  amountZats: string
  feeZats: string
  quoteId: string
}

export type BonsaiStatus = 'inactive' | 'unknown' | 'pq_unavailable' | 'ready'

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

type BonsaiBalance = {
  confirmedZats: string
  pendingZats: string
}

type BonsaiReceiverProjection = Pick<BonsaiDiscoveredReceiver, 'index' | 'address'> & BonsaiBalance

export type BonsaiAccountProjection = BonsaiBalance & {
  defaultAddress: string
  receivers: BonsaiReceiverProjection[]
}

export function projectBonsaiBalance({
  totalBalance,
  spendableBalance,
  pendingBalance
}: BonsaiReceiverBalance): BonsaiBalance {
  if (
    ![totalBalance, spendableBalance, pendingBalance].every(
      value => typeof value === 'string' && /^(0|[1-9]\d{0,15})$/.test(value)
    ) ||
    BigInt(spendableBalance) + BigInt(pendingBalance) !== BigInt(totalBalance)
  ) {
    throw new Error('Invalid Bonsai balance')
  }
  return { confirmedZats: spendableBalance, pendingZats: pendingBalance }
}

export function reserveBonsaiBroadcast(
  account: BonsaiAccountProjection,
  tx: Transaction
): BonsaiAccountProjection {
  if (
    tx.fromType !== 'bonsai' ||
    !tx.nu8 ||
    !tx.txHash ||
    tx.submissionUnknown ||
    (tx.status !== 'pending' && tx.status !== 'confirming')
  )
    return account
  const index = account.receivers.findIndex(receiver => receiver.address === tx.from)
  if (index < 0) return account
  const receivers = [...account.receivers]
  const receiver = receivers[index]
  const available = BigInt(receiver.confirmedZats)
  const debit = BigInt(parseDisplayUnitAmount(tx.amount, ZEC_DECIMALS)) + BigInt(tx.nu8.feeZats)
  const reserved = debit < available ? debit : available
  receivers[index] = { ...receiver, confirmedZats: (available - reserved).toString() }
  return {
    ...account,
    receivers,
    confirmedZats: (BigInt(account.confirmedZats) - reserved).toString()
  }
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
  getPage: (startIndex: number, checkpoint?: BonsaiDiscoveryCheckpoint) => Promise<BonsaiDiscovery>,
  canApply: () => boolean
): Promise<BonsaiAccountProjection | undefined> {
  let startIndex = 0
  let checkpoint: BonsaiDiscoveryCheckpoint | undefined
  let defaultAddress: string | undefined
  let confirmedZats = 0n
  let pendingZats = 0n
  const receivers: BonsaiReceiverProjection[] = []
  const seen = new Set<string>()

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
      throw new Error('Bonsai discovery checkpoint changed')
    }

    for (const { index, address, balance, history } of page.receivers) {
      if (seen.has(address)) throw new Error('Duplicate Bonsai receiver')
      seen.add(address)
      if (index === 0) defaultAddress = address
      const projected = projectBonsaiBalance(balance)
      if (balance.totalBalance === '0' && history.length === 0) continue
      confirmedZats += BigInt(projected.confirmedZats)
      pendingZats += BigInt(projected.pendingZats)
      receivers.push({ index, address, ...projected })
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
