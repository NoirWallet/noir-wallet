import { loadActiveEvmPortfolioContext } from '@/infrastructure/chains/evm'
import {
  createEvmDeviceSigner,
  type EvmDeviceApproval,
  type EvmDeviceBinding
} from '@/infrastructure/keyring/evm-device-adapter'
import {
  EvmMessageExecution,
  bindEvmMessageDevice
} from '@/infrastructure/keyring/evm-message-signing'
import { HardwareEvmSigningContextResolver } from '@/infrastructure/keyring/hardware-evm-signing-context'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { credentialSession } from '../../wallet/credential-session'
import type { ChainAccount } from '@/core/accounts/domain'
import { globalPeaReader } from '@/infrastructure/chains/evm/evm-account-identity'
import { EvmTransactionSigning } from '@/infrastructure/keyring/evm-transaction-signing'
import type { BackgroundEvmTransferControllerOptions } from './evm-transfer-controller'
import { signingAdapter } from '../../hardware/registry'

const sign = createEvmDeviceSigner(vendor => signingAdapter(vendor)?.evm?.sign)
async function signTransaction(
  signer: EvmDeviceBinding,
  unsignedTransactionHex: string,
  binding: EvmDeviceApproval
): Promise<string> {
  const signed = await sign(signer, { kind: 'transaction', unsignedTransactionHex }, binding)
  return signed.signatureHex
}

function createResolver(storage: IndexedDbStorageV2Repository) {
  return new HardwareEvmSigningContextResolver({
    storageRepository: storage,
    credentialRepository: new IndexedDbCredentialRepository(),
    credentials: credentialSession,
    network: DEFAULT_NETWORK
  })
}

export function createEvmMessageExecution(
  signer = new EvmMultichainSigningClient({ credentials: credentialSession }),
  storage = new IndexedDbStorageV2Repository(),
  resolver = createResolver(storage)
): EvmMessageExecution {
  return new EvmMessageExecution({
    signer,
    loadContext: chainId => loadActiveEvmPortfolioContext(storage, chainId),
    hardware: bindEvmMessageDevice(resolver, () => credentialSession.getUnlockEpoch(), sign)
  })
}

export function createEvmSigning(
  storage: IndexedDbStorageV2Repository,
  runActiveOperation: <Result>(operation: () => Promise<Result>) => Promise<Result>
) {
  const signerClient = new EvmMultichainSigningClient({ credentials: credentialSession })
  const hardware = createResolver(storage)
  return {
    messages: createEvmMessageExecution(signerClient, storage, hardware),
    readers: {
      readHardwarePrivateAddress: (account: ChainAccount) => hardware.readPrivateAddress(account),
      resolvePrivateExecutionAddress: globalPeaReader(signerClient)
    },
    transactions: new EvmTransactionSigning({
      signer: signerClient,
      runActiveOperation,
      hardware:
        DEFAULT_NETWORK === 'mainnet'
          ? {
              device: hardware,
              getUnlockEpoch: () => credentialSession.getUnlockEpoch(),
              sign: signTransaction
            }
          : undefined
    })
  }
}

export function createEvmTransferSigning(
  storage: IndexedDbStorageV2Repository
): Pick<
  BackgroundEvmTransferControllerOptions,
  'requestTransactionSignature' | 'resolveExternalSigner' | 'resolvePrivateExecutionAccount'
> {
  const externalSigner = createResolver(storage)
  const peaSigner = new EvmMultichainSigningClient({ credentials: credentialSession })
  return {
    requestTransactionSignature: (pending, options, sign) =>
      sign((identity, unsigned) =>
        signTransaction(identity, unsigned, {
          ...options,
          scope: { ...pending.scope, chainId: pending.prepared.chainId },
          payloadFingerprint: { algorithm: 'sha256', digestHex: pending.payloadFingerprint },
          expiresAt: pending.expiresAt,
          summary: pending.signingSummary
        })
      ),
    resolveExternalSigner: (chainAccount, mode) => externalSigner.resolve(chainAccount, mode),
    resolvePrivateExecutionAccount: async (context, addressIndex) => {
      const pea = await peaSigner.deriveGlobalPea(
        context.chainAccount.scope.keyDomainId,
        addressIndex
      )
      return Object.freeze({
        kind: 'pea' as const,
        address: pea.address,
        addressIndex
      })
    }
  }
}
