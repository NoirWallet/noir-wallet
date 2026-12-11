import { safeBig } from '@/lib/big'
import { ZEC_DECIMALS } from '@/config/wallet'
import { resolveMinedTransactionStatus } from '@/lib/transaction-status'
import { formatAmount } from '@/lib/number-format'
import type { WasmTransactionEntry } from '@/core/worker/types'
import type { AccountData, AddressType, Network, Transaction, TransactionType } from '@/types'

export function wasmTxidToHex(txid: number[]): string {
  return Array.from(txid)
    .reverse()
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

const ZCASH_GENESIS_TS = 1477612800
const ZCASH_BLOCK_INTERVAL = 75

function estimateTimestampFromHeight(height: number): number {
  return (ZCASH_GENESIS_TS + height * ZCASH_BLOCK_INTERVAL) * 1000
}

function mapWasmKind(kind: string): TransactionType {
  if (kind === 'send' || kind === 'receive' || kind === 'shield') return kind
  return 'receive'
}

export function isWalletCreatedWasmEntry(entry: WasmTransactionEntry): boolean {
  return entry.kind === 'send' || entry.kind === 'shield'
}

export function wasmEntryToTransaction(
  entry: WasmTransactionEntry,
  account: AccountData,
  network: Network,
  chainTip: number,
  scannedHeight: number
): Transaction {
  const txHash = wasmTxidToHex(entry.txid)
  const transparentReceive = Number(entry.transparent_received_zatoshis ?? 0) > 0
  const type: TransactionType = transparentReceive ? 'receive' : mapWasmKind(entry.kind)
  const receiveTrust =
    transparentReceive && isWalletCreatedWasmEntry(entry) ? 'trusted' : 'untrusted'
  const confirmationState = resolveMinedTransactionStatus(
    entry.status,
    entry.mined_height,
    chainTip,
    type,
    receiveTrust,
    scannedHeight
  )
  const fromType: AddressType = transparentReceive ? 'transparent' : 'shielded'
  const zatoshis = safeBig(
    transparentReceive ? entry.transparent_received_zatoshis || 0 : entry.amount_zatoshis || 0
  )
    .abs()
    .toFixed(0)

  let timestamp = 0
  if (entry.timestamp && Number(entry.timestamp) > 0) {
    timestamp = Number(entry.timestamp) * 1000
  } else if (entry.mined_height && Number(entry.mined_height) > 0) {
    timestamp = estimateTimestampFromHeight(Number(entry.mined_height))
  }

  return {
    id: `wasm_${txHash}`,
    txHash,
    ...confirmationState,
    type,
    amount: formatAmount(zatoshis, ZEC_DECIMALS),
    to: transparentReceive ? account.addresses.transparent || '' : '',
    from: '',
    fromType,
    memo: entry.memo || undefined,
    fee: entry.fee_zatoshis ? formatAmount(String(entry.fee_zatoshis), ZEC_DECIMALS) : '0',
    timestamp,
    network
  }
}
