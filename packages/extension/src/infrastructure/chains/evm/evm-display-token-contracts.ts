import type { SigningSummary } from '@/core/keyring/domain'
import { MAX_DISPLAYED_ERC20_METADATA } from '@/core/chains/evm/displayed-erc20-metadata'
import { decodeErc20CalldataRequest } from './evm-contract-call-classification'
import { decodeEvmPermitReview } from './evm-permit-review'

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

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
