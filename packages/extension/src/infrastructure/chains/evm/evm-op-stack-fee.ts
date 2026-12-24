import { serializeTransaction, type Hex } from 'viem'

const OP_STACK_CHAIN_IDS = new Set(['eip155:8453', 'eip155:84532'])

export function isOpStackEvmChain(chainId: string): boolean {
  return OP_STACK_CHAIN_IDS.has(chainId)
}

export function addEvmL1FeeWei(maximumFeeWei: string, l1FeeWei?: string | null): string {
  if (l1FeeWei == null || l1FeeWei === '') return maximumFeeWei
  if (!/^(0|[1-9]\d*)$/.test(maximumFeeWei) || !/^(0|[1-9]\d*)$/.test(l1FeeWei)) {
    throw new Error('Invalid EVM fee amount')
  }
  return (BigInt(maximumFeeWei) + BigInt(l1FeeWei)).toString()
}

export function unsignedEvmTransactionSize(transaction: {
  readonly type: 'legacy' | 'eip1559'
  readonly chainId: string
  readonly nonce: string
  readonly gasLimit: string
  readonly to: string
  readonly value: string
  readonly input: string
  readonly gasPrice?: string
  readonly maxFeePerGas?: string
  readonly maxPriorityFeePerGas?: string
}): number {
  const chainId = Number(transaction.chainId)
  const nonce = Number(transaction.nonce)
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || !Number.isSafeInteger(nonce) || nonce < 0) {
    throw new Error('Invalid EVM transaction identity')
  }
  const serialized =
    transaction.type === 'legacy'
      ? serializeTransaction({
          type: 'legacy',
          chainId,
          nonce,
          gasPrice: BigInt(transaction.gasPrice ?? '0'),
          gas: BigInt(transaction.gasLimit),
          to: transaction.to as Hex,
          value: BigInt(transaction.value),
          data: transaction.input as Hex
        })
      : serializeTransaction({
          type: 'eip1559',
          chainId,
          nonce,
          maxFeePerGas: BigInt(transaction.maxFeePerGas ?? '0'),
          maxPriorityFeePerGas: BigInt(transaction.maxPriorityFeePerGas ?? '0'),
          gas: BigInt(transaction.gasLimit),
          to: transaction.to as Hex,
          value: BigInt(transaction.value),
          data: transaction.input as Hex,
          accessList: []
        })
  return (serialized.length - 2) / 2
}
