import {
  applyNearAddedAccountPlan,
  planNearAddedAccountRecovery,
  type NearAddedAccountPlan,
  type NearMnemonicCreateEffect,
  type NearMnemonicDerivedKey,
  type NearMnemonicKeyScheme
} from '@/core/chains/near/mnemonic-create'
import { discoverNearAccountCandidates } from '@/infrastructure/chains/near/discovery'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'

export async function applyAddedNearAccount(input: {
  readonly plan: NearAddedAccountPlan
  readonly accountIndex: number
  readonly network: 'mainnet' | 'testnet'
  readonly effect: NearMnemonicCreateEffect
  readonly now?: () => number
  readonly rpc?: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly fetchImpl?: typeof fetch
}): Promise<boolean> {
  const effect = rememberDerivedKeys(input.effect)
  if (!input.plan.offerNamed) return false
  if (input.network === 'mainnet' && input.plan.keys.some(key => key.scheme === 'ml-dsa-65')) {
    const recovered = await recoverExistingNearAccount({ ...input, effect })
    if (recovered) return false
  }
  await applyNearAddedAccountPlan(input.plan, input.accountIndex, effect)
  return true
}

async function recoverExistingNearAccount(input: {
  readonly accountIndex: number
  readonly effect: NearMnemonicCreateEffect
  readonly now?: () => number
  readonly rpc?: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly fetchImpl?: typeof fetch
  readonly network: 'mainnet' | 'testnet'
}): Promise<boolean> {
  if (!input.rpc) throw new Error('NEAR account discovery requires an RPC client')
  const ed25519 = await input.effect.derive('ed25519')
  const mlDsa = await input.effect.derive('ml-dsa-65')
  const mlDsaFullAccessAccountIds = new Set<string>()
  const ed25519FullAccessAccountIds = new Set<string>()
  let candidates: readonly {
    readonly accountId: string
    readonly kind: 'named' | 'implicit'
    readonly fullAccess: boolean
  }[]
  try {
    // An ed25519 key can be removed while this index's ML-DSA key still controls the account.
    const discovered = await discoverNearAccountCandidates({
      network: input.network,
      publicKeys: [ed25519.publicKey, mlDsa.publicKey],
      flow: 'mnemonic',
      importedAccountIds: new Set<string>(),
      rpc: watchFullAccess(input.rpc, {
        ed25519PublicKey: ed25519.publicKey,
        mlDsaPublicKey: mlDsa.publicKey,
        ed25519FullAccessAccountIds,
        mlDsaFullAccessAccountIds
      }),
      ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl })
    })
    candidates = discovered.candidates
  } catch {
    // A failed lookup still offers the named account page.
    return false
  }
  const recovery = planNearAddedAccountRecovery({
    accountIndex: input.accountIndex,
    ed25519,
    mlDsa,
    candidates,
    mlDsaFullAccessAccountIds,
    ed25519FullAccessAccountIds,
    now: (input.now ?? Date.now)()
  })
  if (!recovery) return false
  if (!input.effect.pinAccount) {
    throw new Error('NEAR added account recovery requires an identity pin')
  }
  for (const record of recovery.saves) await input.effect.save(record)
  await input.effect.setPrimary(recovery.primary.scheme, recovery.primary.publicKey)
  await input.effect.pinAccount(recovery.pin.address, recovery.pin.implicitAddress)
  return true
}

function rememberDerivedKeys(effect: NearMnemonicCreateEffect): NearMnemonicCreateEffect {
  const derived = new Map<NearMnemonicKeyScheme, Promise<NearMnemonicDerivedKey>>()
  const pinAccount = effect.pinAccount
  return {
    derive(scheme) {
      const pending = derived.get(scheme) ?? effect.derive(scheme)
      derived.set(scheme, pending)
      return pending
    },
    save: record => effect.save(record),
    setPrimary: (scheme, publicKey) => effect.setPrimary(scheme, publicKey),
    pinImplicit: address => effect.pinImplicit(address),
    ...(pinAccount === undefined
      ? {}
      : {
          pinAccount: (address: string, implicitAddress: string) =>
            pinAccount(address, implicitAddress)
        })
  }
}

function watchFullAccess(
  rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>,
  input: {
    readonly ed25519PublicKey: string
    readonly mlDsaPublicKey: string
    readonly ed25519FullAccessAccountIds: Set<string>
    readonly mlDsaFullAccessAccountIds: Set<string>
  }
): Pick<NearReadRpc, 'getAccount' | 'getAccessKey'> {
  return {
    getAccount: (accountId, signal) => rpc.getAccount(accountId, signal),
    async getAccessKey(accountId, publicKey, signal) {
      const snapshot = await rpc.getAccessKey(accountId, publicKey, signal)
      if (
        snapshot === null ||
        snapshot.accountId !== accountId ||
        snapshot.publicKey !== publicKey ||
        snapshot.permission.kind !== 'full-access'
      ) {
        return snapshot
      }
      if (publicKey === input.mlDsaPublicKey) input.mlDsaFullAccessAccountIds.add(accountId)
      if (publicKey === input.ed25519PublicKey) input.ed25519FullAccessAccountIds.add(accountId)
      return snapshot
    }
  }
}
