import {
  nearDAppTransactionSigningKind,
  type NearDAppExecutionIdentity
} from '@/core/accounts/execution-identity'
import { parseNearAccountId } from '@/core/chains/near'
import { supportsNearPrivateExecution } from '@/core/chains/near/execution-capability'
import { PrivateExecutionUnavailableError } from '@/core/dapp/dapp-execution-mode'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { ActiveNearTransferContext } from '../../chains/near/near-transfer-controller'
import { dappExecutionModeCoordinator, dappExecutionModeRequestGate } from '../dapp-execution-mode'

export async function resolveNearDAppExecutionIdentity(input: {
  readonly context: ActiveNearTransferContext
  readonly reference: { readonly walletId: string; readonly accountId: string }
  readonly deriveNearPea: (
    keyDomainId: ActiveNearTransferContext['chainAccount']['scope']['keyDomainId'],
    accountIndex: number
  ) => Promise<Readonly<{ readonly address: string; readonly publicKey: string }>>
}): Promise<NearDAppExecutionIdentity> {
  const { context, reference } = input
  const token = dappExecutionModeRequestGate.capture({
    network: DEFAULT_NETWORK,
    keyDomainId: reference.walletId,
    accountId: reference.accountId
  })
  const state = await dappExecutionModeCoordinator.read(token.scope)
  if (state.mode === 'private' && (!state.privateAvailable || !state.privateSetupCompleted)) {
    throw new PrivateExecutionUnavailableError()
  }
  const mainAddress = parseNearAccountId(context.chainAccount.identity.value)
  if (state.mode === 'main') {
    await dappExecutionModeRequestGate.waitForStable(token)
    return Object.freeze({
      mode: 'main',
      address: mainAddress,
      publicKey: context.publicKey,
      signingKind: nearDAppTransactionSigningKind('main'),
      revision: token.revision
    })
  }

  const source = context.keyDomainSource
  if (!supportsNearPrivateExecution(source, context.accountIndex)) {
    throw new PrivateExecutionUnavailableError()
  }

  let derived: Readonly<{ readonly address: string; readonly publicKey: string }>
  try {
    derived = await input.deriveNearPea(
      context.chainAccount.scope.keyDomainId,
      context.accountIndex
    )
  } catch (error) {
    throw error instanceof Error ? error : new PrivateExecutionUnavailableError()
  }
  const address = parseNearAccountId(derived.address)
  if (!derived.publicKey) throw new PrivateExecutionUnavailableError()
  await dappExecutionModeRequestGate.waitForStable(token)
  return Object.freeze({
    mode: 'private',
    address,
    publicKey: derived.publicKey,
    signingKind: nearDAppTransactionSigningKind('private'),
    revision: token.revision
  })
}
