import manifest from '../../lib/wasm-pkg/wasm-integrity.json' with { type: 'json' }
import type { Network, Transaction } from '../../types/wallet'
import { ZEC_DECIMALS } from '../../config/wallet.ts'
import { formatBaseUnitDecimalAmount } from '../../lib/number-format.ts'
import { resolveMinedTransactionStatus } from '../../lib/transaction-status.ts'
import type {
  BonsaiDiscoveredReceiver,
  BonsaiDiscovery
} from '../../lib/wasm-pkg/zcash_wallet_wasm'

type BonsaiCheckpoint = Pick<BonsaiDiscovery, 'height' | 'blockHash'>

export function projectBonsaiHistory(
  receivers: readonly Pick<BonsaiDiscoveredReceiver, 'address' | 'history'>[],
  tip: number,
  network: Network,
  timestampAtHeight: (height: number) => number
): Transaction[] {
  const payments = new Map<
    string,
    { height: number; delta: bigint; from: Set<string>; to: Set<string> }
  >()
  for (const { address, history } of receivers) {
    for (const { txid, minedHeight, received, spent } of history) {
      const payment = payments.get(txid) ?? {
        height: minedHeight,
        delta: 0n,
        from: new Set<string>(),
        to: new Set<string>()
      }
      if (spent.length) payment.from.add(address)
      if (received.length) payment.to.add(address)
      for (const input of spent) payment.delta -= BigInt(input.valueZats)
      for (const output of received) payment.delta += BigInt(output.valueZats)
      payments.set(txid, payment)
    }
  }
  return Array.from(payments, ([txHash, { height, delta, from, to }]) => {
    const debit = delta < 0n
    const type = debit ? 'send' : 'receive'
    return {
      id: `wasm_bonsai_${txHash}`,
      txHash,
      network,
      type,
      fromType: 'bonsai',
      amount: formatBaseUnitDecimalAmount(debit ? -delta : delta, ZEC_DECIMALS),
      fee: '',
      from: from.size === 1 ? [...from][0] : '',
      to: !debit && to.size === 1 ? [...to][0] : '',
      timestamp: timestampAtHeight(height),
      ...resolveMinedTransactionStatus('mined', height, tip, type)
    }
  })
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
