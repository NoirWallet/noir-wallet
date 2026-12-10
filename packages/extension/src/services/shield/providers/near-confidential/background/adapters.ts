import type { ChainId } from '@/core/chains/domain'
import type { AssetRegistry } from '@/core/chains/registry'
import {
  buildEvmTransfer,
  type EvmTransactionRpc,
  type PreparedEvmTransfer
} from '@/infrastructure/chains/evm'
import type {
  ConfidentialDepositAdapter,
  ConfidentialDepositCancelInput,
  ConfidentialDepositConfirmation,
  ConfidentialDepositConfirmInput,
  ConfidentialDepositPrepareInput,
  ConfidentialPreparedDeposit
} from '@/services/shield/providers/near-confidential/deposit'
import { requireConfidentialPea, type ConfidentialSigningIdentity } from './signer'

export { NearConfidentialDepositAdapter } from '@/services/shield/providers/near-confidential/deposit'
export type {
  ConfidentialDepositAdapter,
  ConfidentialDepositCancelInput,
  ConfidentialDepositConfirmation,
  ConfidentialDepositConfirmInput,
  ConfidentialDepositPrepareInput,
  ConfidentialPreparedDeposit,
  NearConfidentialAccount,
  NearConfidentialDepositSigning
} from '@/services/shield/providers/near-confidential/deposit'

interface ConfidentialDepositTransactions {
  prepareTransaction(input: {
    readonly identity: ConfidentialSigningIdentity
    readonly prepared: PreparedEvmTransfer
    readonly sourceDomain?: 'public' | 'private'
  }): Promise<
    Readonly<{
      commandId: string
      payloadFingerprint: string
      expiresAt: number
    }>
  >
  confirmTransaction(
    input: ConfidentialDepositConfirmInput
  ): Promise<ConfidentialDepositConfirmation>
  cancelTransaction(input: ConfidentialDepositCancelInput): Promise<void>
}

// Production identities use kind 'evm'. Earlier EVM identities omit kind.
export function isEvmConfidentialDepositIdentity(identity: { readonly kind?: string }): boolean {
  return identity.kind === undefined || identity.kind === 'evm'
}

export class EvmConfidentialDepositAdapter implements ConfidentialDepositAdapter {
  readonly kind = 'evm' as const

  constructor(
    private readonly transactions: ConfidentialDepositTransactions,
    private readonly assets: AssetRegistry,
    private readonly rpc: (chainId: ChainId) => EvmTransactionRpc
  ) {}

  async prepareDeposit(
    input: ConfidentialDepositPrepareInput
  ): Promise<ConfidentialPreparedDeposit> {
    const prepared = await buildEvmTransfer({
      chainId: input.chainId,
      chainAccount: input.identity.context.chainAccount,
      ...(input.sourceDomain === 'private'
        ? {
            executionAccount: {
              kind: 'pea' as const,
              address: requireConfidentialPea(input.identity),
              addressIndex: input.identity.addressIndex
            }
          }
        : {}),
      assets: this.assets,
      intent: {
        assetId: input.assetId,
        recipient: input.recipient,
        amountRaw: input.amountRaw
      },
      rpc: this.rpc(input.chainId),
      ...(input.feeSelection ? { feeSelection: input.feeSelection } : { feeTier: input.feeTier })
    })
    const signing = await this.transactions.prepareTransaction({
      identity: input.identity,
      prepared,
      ...(input.sourceDomain === undefined ? {} : { sourceDomain: input.sourceDomain })
    })
    return Object.freeze({
      ...signing,
      preparedTransfer: prepared
    })
  }

  confirmDeposit(input: ConfidentialDepositConfirmInput): Promise<ConfidentialDepositConfirmation> {
    return this.transactions.confirmTransaction(input)
  }

  cancelDeposit(input: ConfidentialDepositCancelInput): Promise<void> {
    return this.transactions.cancelTransaction(input)
  }
}
