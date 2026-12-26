import type { ChainAccount } from '@/core/accounts/domain'
import type { ChainId } from '@/core/chains/domain'

import { evmPathFields } from '@/core/chains/evm/derivation-path'

export interface EvmAccountBinding {
  readonly address: string
  readonly addressIndex: number
}

export function parseEvmAccountBinding(
  chainAccount: ChainAccount,
  expectedChainId: ChainId
): EvmAccountBinding {
  const { path, scheme } = chainAccount.derivation
  const imported = scheme === 'imported' && path === 'm'
  const fields = scheme === 'bip44' ? evmPathFields(path) : null
  if (
    chainAccount.scope.chainId !== expectedChainId ||
    (!imported && !fields) ||
    (fields?.legacy && fields.account !== 0) ||
    chainAccount.identity.kind !== 'account-identifier' ||
    !/^0x[0-9a-fA-F]{40}$/.test(chainAccount.identity.value)
  ) {
    throw new Error('Invalid EVM ChainAccount')
  }
  return Object.freeze({
    address: chainAccount.identity.value,
    addressIndex: fields?.addressIndex ?? 0
  })
}
