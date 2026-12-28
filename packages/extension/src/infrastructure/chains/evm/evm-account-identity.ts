import { parseAccountId, type ChainAccount, type ChainAccountScope } from '@/core/accounts/domain'
import { keySourceSupportsChainFamily, resolveKeyDomain } from '@/core/accounts/application'
import type { ChainAccountIdentity } from '@/core/chains/domain'
import { isPrivateEvmAddress, privateIdentityKind } from '@/core/chains/evm/execution-capability'
import { parseKeyDomainId, type KeyDomainId, type KeyDomainSource } from '@/core/keyring/domain'
import { assertEvmDerivationSource } from '@/infrastructure/keyring/hardware-evm-signing-context'
import type { StorageV2GenerationId, StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'

export interface EvmIdentityContext {
  readonly generationId: StorageV2GenerationId
  readonly chainAccount: ChainAccount
  readonly keyDomainSource: KeyDomainSource
}

export interface EvmAccountIdentity {
  readonly scope: ChainAccountScope
  readonly mode: 'main' | 'private'
  readonly identity: ChainAccountIdentity
}

export interface EvmIdentityReaders {
  readonly readHardwarePrivateAddress?: (account: ChainAccount) => Promise<string | undefined>
  readonly resolvePrivateExecutionAddress?: (
    context: EvmIdentityContext,
    addressIndex: number
  ) => Promise<string | null>
}

export interface GlobalPeaDerivation {
  deriveGlobalPea(
    keyDomainId: KeyDomainId,
    addressIndex: number
  ): Promise<{ readonly address: string }>
}

export function globalPeaReader(
  derivation: GlobalPeaDerivation,
  unlocked?: () => Promise<boolean>
) {
  return async ({ chainAccount }: EvmIdentityContext, addressIndex: number) => {
    if (unlocked && !(await unlocked())) return null
    return (await derivation.deriveGlobalPea(chainAccount.scope.keyDomainId, addressIndex)).address
  }
}

export { privateIdentityKind } from '@/core/chains/evm/execution-capability'

export function findEvmIdentityContext(
  snapshot: StorageV2Snapshot,
  scope: { readonly keyDomainId: string; readonly accountId: string },
  chainIds: ReadonlySet<string>
): EvmIdentityContext | null {
  const keyDomainId = parseKeyDomainId(scope.keyDomainId)
  const accountId = parseAccountId(scope.accountId)
  const { source } = resolveKeyDomain(snapshot.keyDomains, keyDomainId)
  if (!keySourceSupportsChainFamily(source, 'evm')) return null
  const matches = snapshot.chainAccounts.filter(
    ({ scope: candidate }) =>
      candidate.keyDomainId === keyDomainId &&
      candidate.accountId === accountId &&
      candidate.chainId.startsWith('eip155:') &&
      chainIds.has(candidate.chainId)
  )
  const [chainAccount] = matches
  if (!chainAccount) return null
  if (
    new Set(matches.map(item => item.scope.chainId)).size !== matches.length ||
    matches.some(
      item =>
        item.identity.kind !== chainAccount.identity.kind ||
        item.identity.value.toLowerCase() !== chainAccount.identity.value.toLowerCase() ||
        item.derivation.path !== chainAccount.derivation.path ||
        item.derivation.scheme !== chainAccount.derivation.scheme
    )
  ) {
    throw new Error('Active Account has ambiguous EVM ChainAccounts')
  }
  assertEvmDerivationSource(chainAccount, source)
  return Object.freeze({
    generationId: snapshot.manifest.generationId,
    chainAccount,
    keyDomainSource: source
  })
}

export async function resolveIdentity(
  context: EvmIdentityContext,
  mode: EvmAccountIdentity['mode'],
  readers: EvmIdentityReaders
): Promise<EvmAccountIdentity | null | undefined> {
  const { chainAccount, keyDomainSource } = context
  const { scope, identity } = chainAccount
  if (
    !scope.chainId.startsWith('eip155:') ||
    !keySourceSupportsChainFamily(keyDomainSource, 'evm')
  ) {
    throw new Error('Invalid EVM identity scope')
  }
  assertEvmDerivationSource(chainAccount, keyDomainSource)
  const binding = parseEvmAccountBinding(chainAccount, scope.chainId)
  if (mode === 'main') return Object.freeze({ scope, mode, identity })
  if (mode !== 'private') throw new Error('Invalid EVM execution mode')
  const kind = privateIdentityKind(keyDomainSource)
  const address =
    kind === 'derived'
      ? await readers.resolvePrivateExecutionAddress?.(context, binding.addressIndex)
      : kind === 'bound'
        ? await readers.readHardwarePrivateAddress?.(chainAccount)
        : undefined
  if (address === null || address === undefined) return address
  if (!isPrivateEvmAddress(address, [{ value: binding.address }])) {
    throw new Error('Invalid private EVM identity')
  }
  return Object.freeze({
    scope,
    mode,
    identity: Object.freeze({ kind: 'account-identifier' as const, value: address })
  })
}

export async function listIdentities(context: EvmIdentityContext, readers: EvmIdentityReaders) {
  const main = await resolveIdentity(context, 'main', readers)
  if (!main) throw new Error('Missing public EVM identity')
  const incognito = await resolveIdentity(context, 'private', readers).catch(error => {
    if (privateIdentityKind(context.keyDomainSource) === 'bound') return undefined
    if (
      error instanceof Error &&
      (error.message === 'Wallet is locked' || error.message === 'Credential is not unlocked')
    )
      return undefined
    throw error
  })
  return Object.freeze(incognito ? [main, incognito] : [main])
}

export function createEvmPrivateAddressReader(readers: EvmIdentityReaders) {
  const addresses = new Map<string, Promise<string | undefined>>()
  return (context: EvmIdentityContext) => {
    const { derivation, identity } = context.chainAccount
    const key = JSON.stringify([
      derivation.scheme,
      derivation.path,
      identity.kind,
      identity.value.toLowerCase()
    ])
    let address = addresses.get(key)
    if (!address) {
      address = listIdentities(context, readers).then(
        identities => identities.find(item => item.mode === 'private')?.identity.value
      )
      addresses.set(key, address)
    }
    return address
  }
}
