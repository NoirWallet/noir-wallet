import type { EvmTypedDataValue, SigningSummary } from '@/core/keyring/domain'
import { MAX_DISPLAYED_ERC20_METADATA } from '@/core/chains/evm/displayed-erc20-metadata'
import { decodeErc20CalldataRequest } from '@/core/chains/evm/contract-call-classification'
import { decodeEvmPermitReview } from './evm-permit-review'

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const NATIVE_TOKEN_SENTINELS = new Set([
  '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  '0x0000000000000000000000000000000000000000'
])
const TOKEN_MESSAGE_FIELDS = new Set(['sellToken', 'buyToken', 'token'])

function collectTypedDataTokenAddresses(
  value: EvmTypedDataValue,
  fieldName: string | undefined,
  add: (address: string) => void
): void {
  switch (value.kind) {
    case 'scalar':
      if (
        fieldName &&
        TOKEN_MESSAGE_FIELDS.has(fieldName) &&
        ADDRESS.test(value.value) &&
        !NATIVE_TOKEN_SENTINELS.has(value.value.toLowerCase())
      ) {
        add(value.value)
      }
      return
    case 'struct':
      for (const field of value.fields) {
        collectTypedDataTokenAddresses(field.value, field.name, add)
      }
      return
    case 'array':
      for (const item of value.items) {
        collectTypedDataTokenAddresses(item, fieldName, add)
      }
      return
  }
}

export function evmDisplayTokenContracts(
  summary: SigningSummary,
  trustedContractAddresses: readonly string[]
): readonly string[] {
  const trusted = new Set(trustedContractAddresses.map(address => address.toLowerCase()))
  const contracts: string[] = []
  const seen = new Set<string>()
  const add = (address: string) => {
    if (!ADDRESS.test(address)) return
    const key = address.toLowerCase()
    if (trusted.has(key) || seen.has(key) || contracts.length >= MAX_DISPLAYED_ERC20_METADATA) {
      return
    }
    seen.add(key)
    contracts.push(address)
  }
  if (summary.schema === 'evm.typed-data.v1') {
    for (const token of decodeEvmPermitReview(summary)?.tokens ?? []) add(token.contractAddress)
    collectTypedDataTokenAddresses(summary.fields.message, undefined, add)
    return contracts
  }
  if (summary.schema !== 'evm.transaction.v1' || summary.fields.to === null) return contracts
  if (summary.fields.calldata.encoding !== 'hex') return contracts
  const request = decodeErc20CalldataRequest(summary.fields.calldata.value)
  if (
    request?.kind === 'approve' ||
    request?.kind === 'transfer' ||
    request?.kind === 'transferFrom'
  ) {
    add(summary.fields.to)
  }
  return contracts
}
