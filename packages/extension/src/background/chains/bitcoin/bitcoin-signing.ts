import { networks, Psbt } from 'bitcoinjs-lib'
import { Buffer } from 'buffer'
import type { BitcoinNetworkConfig } from '@/config/networks'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import {
  BitcoinProviderError,
  type ParsedBitcoinMessageRequest,
  type ParsedBitcoinPsbtRequest
} from '@/core/dapp/bitcoin-provider'
import type { PreparedSigningCommand, SigningResult } from '@/core/keyring/ports'
import type {
  ActiveBitcoinDiscoveryContext,
  BitcoinTransactionRpc
} from '@/infrastructure/chains/bitcoin'
import type { BitcoinMultichainDerivationClient } from '@/infrastructure/keyring/multichain/bitcoin-derivation-client'
import type {
  BitcoinMultichainSigningClient,
  bindBitcoinDeviceRequest
} from '@/infrastructure/keyring/multichain/bitcoin-signing-client'
import { hardwareOperations } from '@/core/keyring/domain/hardware-capabilities'
import { bitcoinInputsNeedPreviousTransactions } from '@/infrastructure/chains/bitcoin/bitcoin-psbt-builder'
import { bytesToBase64, hexToBytes } from '@/lib/bytes'
import { getTrustedChainAdapter } from '../index'
import type {
  BackgroundBitcoinTransferController,
  BackgroundBitcoinTransferReview
} from './bitcoin-transfer-controller'
import type { DAppHandler } from '../../dapp/dapp-handler'
import { signingAdapter } from '../../hardware/registry'

type Decision = Awaited<ReturnType<DAppHandler['requestExternalApproval']>>
type SigningReview = Pick<PreparedSigningCommand, 'summary' | 'payloadFingerprint' | 'expiresAt'>
type Approval = {
  readonly origin: string
  readonly decision: Decision
  readonly validate: () => Promise<void>
}

export interface BitcoinSigningAccount {
  readonly context: ActiveBitcoinDiscoveryContext
  readonly address: string
  readonly publicKey: string
  readonly addressType: BitcoinSupportedAddressType
}

export interface BitcoinSigningOptions {
  readonly network: BitcoinNetworkConfig
  readonly runActiveOperation: <T>(operation: () => Promise<T>) => Promise<T>
  readonly derivation: Pick<BitcoinMultichainDerivationClient, 'deriveAddress'>
  readonly signer: Pick<BitcoinMultichainSigningClient, 'prepare' | 'confirm' | 'cancel'>
  readonly rpc: Pick<BitcoinTransactionRpc, 'getRawTransaction'>
}

export interface BitcoinAccountSigner {
  prepare(request: ParsedBitcoinMessageRequest | ParsedBitcoinPsbtRequest): Promise<{
    review: SigningReview
    confirm(approval: Approval): Promise<SigningResult>
    cancel?(): Promise<void>
  }>
  signTransfer?(
    pending: NonNullable<Awaited<ReturnType<typeof bindBitcoinDeviceRequest>>>,
    review: SigningReview,
    approval: Approval
  ): Promise<string>
  reportFailure?(decision: Decision, error: unknown): Promise<void>
}

export function bitcoinAccountSigner(
  active: BitcoinSigningAccount,
  options: BitcoinSigningOptions,
  operation: 'message' | 'transaction'
): BitcoinAccountSigner {
  const { keyDomainSource, chainAccount, accountIndex } = active.context
  if (keyDomainSource.kind === 'hardware') {
    const bind = signingAdapter(keyDomainSource.vendor)?.bitcoin
    if (!bind || !hardwareOperations(keyDomainSource, 'bitcoin')?.[operation])
      throw new BitcoinProviderError(4200, 'Bitcoin dApp signing is unavailable for this account.')
    return bind(active, options)
  }
  const { signer, runActiveOperation } = options
  const { keyDomainId, chainId } = chainAccount.scope
  const account = { chainId, addressType: active.addressType, accountIndex }
  return {
    async prepare(request) {
      const prepared = await signer.prepare(
        keyDomainId,
        'message' in request
          ? {
              ...account,
              kind: 'bitcoin-bip322-message',
              change: false,
              addressIndex: 0,
              message: request.message
            }
          : {
              ...account,
              kind: 'bitcoin-psbt',
              psbt: await withPreviousTransactions(request.psbtHex, active, options)
            }
      )
      const { summary, payloadFingerprint, expiresAt } = prepared
      return {
        review: { summary, payloadFingerprint, expiresAt },
        confirm: ({ validate }) =>
          runActiveOperation(async () => {
            await validate()
            const result = await signer.confirm(keyDomainId, prepared.commandId)
            await validate()
            return result
          }),
        cancel: () => signer.cancel(keyDomainId, prepared.commandId)
      }
    }
  }
}

export async function approveBitcoinTransfer(
  controller: BackgroundBitcoinTransferController,
  prepared: BackgroundBitcoinTransferReview,
  signer: BitcoinAccountSigner,
  approval: Omit<Approval, 'validate'>,
  authorize: (context?: ActiveBitcoinDiscoveryContext) => Promise<void>
) {
  const id = prepared.graph.root.id
  const digest = prepared.review.payloadFingerprint.digestHex
  try {
    const submission = await getTrustedChainAdapter({
      family: 'bitcoin',
      capability: 'dappTransaction',
      scope: controller
    }).transaction.approve(id, digest, authorize)
    if (submission.status !== 'external-signature-required') return submission
    if (!signer.signTransfer)
      throw new BitcoinProviderError(4200, 'Unsupported external Bitcoin signer')
    const pending = await controller.getExternalSigningRequest(id)
    if (
      !pending ||
      pending.transactionId !== id ||
      pending.chainId !== prepared.review.chainId ||
      pending.payloadFingerprint !== digest ||
      pending.expiresAt !== prepared.review.expiresAt
    )
      throw new Error('Bitcoin signing request does not match the approved transfer')
    const snapshot = JSON.stringify(pending)
    const validate = async () => {
      await authorize()
      if (JSON.stringify(await controller.getExternalSigningRequest(id)) !== snapshot)
        throw new Error('Bitcoin transaction changed before signing')
    }
    const signature = await signer.signTransfer(pending, prepared.review, { ...approval, validate })
    await validate()
    return await controller.submitExternalSignature(id, digest, signature, authorize)
  } catch (error) {
    await signer.reportFailure?.(approval.decision, error)
    throw error
  }
}

// The signer checks every input of a non-Taproot account against its full previous transaction,
// while dApps usually send only witness UTXOs, so the missing transactions come from the chain.
// The signer rejects a witness UTXO that disagrees with the fetched transaction.
async function withPreviousTransactions(
  psbtHex: string,
  { addressType }: BitcoinSigningAccount,
  options: BitcoinSigningOptions
): Promise<string> {
  if (!bitcoinInputsNeedPreviousTransactions(addressType)) {
    return bytesToBase64(hexToBytes(psbtHex))
  }
  const network = options.network.networkMode === 'mainnet' ? networks.bitcoin : networks.testnet
  let psbt: Psbt
  try {
    psbt = Psbt.fromHex(psbtHex, { network })
  } catch {
    // The signer rejects a malformed PSBT with its own error.
    return bytesToBase64(hexToBytes(psbtHex))
  }
  const missing = new Map<string, number[]>()
  psbt.data.inputs.forEach((input, index) => {
    if (input.nonWitnessUtxo) return
    const transactionId = Buffer.from(psbt.txInputs[index].hash).reverse().toString('hex')
    missing.set(transactionId, [...(missing.get(transactionId) ?? []), index])
  })
  if (missing.size === 0) return psbt.toBase64()
  let previous: (readonly [string, Buffer])[]
  try {
    previous = await Promise.all(
      [...missing.keys()].map(
        async transactionId =>
          [
            transactionId,
            Buffer.from(await options.rpc.getRawTransaction(transactionId), 'hex')
          ] as const
      )
    )
  } catch {
    throw new BitcoinProviderError(
      -32603,
      'Noir Wallet could not load the previous transactions this PSBT spends.'
    )
  }
  for (const [transactionId, transaction] of previous) {
    for (const index of missing.get(transactionId) ?? []) {
      psbt.updateInput(index, { nonWitnessUtxo: transaction })
    }
  }
  return psbt.toBase64()
}
