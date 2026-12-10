import type { ChainAccount, ChainAccountScope } from '@/core/accounts/domain'
import { keySourceSupportsChainFamily } from '@/core/accounts/application/key-source-chain-policy'
import type { KeyDomainSource } from '@/core/keyring/domain'

export function selectEvmBalanceAccount(
  scope: ChainAccountScope,
  accounts: readonly ChainAccount[],
  source: KeyDomainSource
): ChainAccount | null {
  if (!keySourceSupportsChainFamily(source, 'evm')) return null
  const matches = accounts.filter(
    account =>
      account.scope.keyDomainId === scope.keyDomainId &&
      account.scope.accountId === scope.accountId &&
      account.scope.chainId === scope.chainId
  )
  if (matches.length === 0) return null
  if (matches.length !== 1) throw new Error('Active Account has ambiguous EVM ChainAccounts')
  const [account] = matches
  if (
    /^m\/44'\/60'\/0'\/(0|[1-9][0-9]*)$/.test(account.derivation.path) &&
    (source.kind !== 'hardware' || source.vendor !== 'ledger')
  )
    throw new Error('Ledger legacy EVM path requires a Ledger KeyDomain')
  return account
}
