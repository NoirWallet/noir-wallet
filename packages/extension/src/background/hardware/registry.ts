import {
  confirmLedgerPrivate,
  confirmLedgerNearPrivate,
  confirmKeystonePrivate,
  type ConfirmNearPrivate
} from './incognito-device'
import type { ConfirmEvmPrivate } from '@/infrastructure/keyring/hardware-evm-signing-context'
import { ledgerNearIncognitoPath } from '@/core/wallet/ledger-derivation-path'
import {
  ledgerPcztAdapter,
  signedPcztAdapter,
  type ZcashDeviceAdapter
} from '@/infrastructure/keyring/zcash-device-adapter'
import { parseChainId } from '@/core/chains/registry'
import { findNearIncognitoBinding } from '@/core/wallet/hardware-incognito-binding'
import {
  deviceOperations,
  type hardwareProfiles
} from '@/core/keyring/domain/hardware-capabilities'
import {
  findLedgerPublicAccount,
  ledgerNearChainIdentity
} from '@/core/wallet/hardware-wallet-data'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { readActiveLedgerHardwareCredential } from '@/infrastructure/keyring/active-hardware-credential-inventory'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import type { ChainId } from '@/core/chains/domain'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import type { DeviceAccount } from '@/infrastructure/keyring/multichain/native-signing-commands'
import type { NearDevice } from '@/infrastructure/keyring/multichain/near-signing-client'
import type { SolanaDevice } from '@/infrastructure/keyring/multichain/solana-signing-client'
import {
  ledgerIdentity,
  keystoneIdentity,
  type DeviceSign
} from '@/infrastructure/keyring/evm-device-adapter'
import type {
  BitcoinAccountSigner,
  BitcoinSigningAccount,
  BitcoinSigningOptions
} from '../chains/bitcoin/bitcoin-signing'
import { ledgerBitcoinSigner } from './ledger-bitcoin-dapp-review'
import { requestKeystoneEvmSignature } from './keystone-evm-message-signing'
import { requestLedgerSignature } from './ledger-signing-coordinator'
import { credentialSession } from '../wallet/credential-session'

async function resolveLedgerSigningAccount(
  keyDomainId: KeyDomainId,
  chainId: ChainId,
  accountIndex: number,
  snapshot: StorageV2Snapshot,
  mode: 'main' | 'private' = 'main'
): Promise<DeviceAccount> {
  const family =
    parseChainId(chainId).namespace === 'solana'
      ? 'solana'
      : parseChainId(chainId).namespace === 'near'
        ? 'near'
        : null
  if (!family) throw new Error('Unsupported Ledger signing chain')
  const accounts = snapshot.accounts.filter(
    item =>
      item.keyDomainId === keyDomainId &&
      item.accountIndex === accountIndex &&
      item.id === snapshot.manifest.activeAccount?.accountId
  )
  if (accounts.length !== 1) throw new Error('Ledger account index does not match active account')
  const chainAccounts = snapshot.chainAccounts.filter(
    item =>
      item.scope.keyDomainId === keyDomainId &&
      item.scope.accountId === accounts[0].id &&
      item.scope.chainId === chainId
  )
  if (chainAccounts.length !== 1) throw new Error('Ledger chain account not registered')
  const credential = await readActiveLedgerHardwareCredential(
    new IndexedDbCredentialRepository(),
    snapshot,
    keyDomainId,
    await credentialSession.getProvisioningPassword()
  )
  const exported = findLedgerPublicAccount(credential, {
    family,
    accountIndex,
    derivationPath: chainAccounts[0].derivation.path
  })
  const chainIdentity =
    exported?.family === 'near' ? ledgerNearChainIdentity(exported) : exported?.address
  if (
    !exported ||
    chainAccounts[0].identity.kind !== 'account-identifier' ||
    chainAccounts[0].identity.value !== chainIdentity
  )
    throw new Error('Ledger public account does not match authenticated credential')
  if (mode === 'private') {
    if (!('incognitoBindings' in credential)) throw new Error('Missing device binding')
    const bound = findNearIncognitoBinding(
      credential.incognitoBindings,
      exported.derivationPath,
      chainIdentity
    )
    if (family !== 'near' || !bound) throw new Error('NEAR Incognito is not bound to this account')
    return Object.freeze({
      accountId: accounts[0].id,
      path: bound.derivationPath,
      address: bound.address,
      publicKey: bound.publicKey,
      mode
    })
  }
  return Object.freeze({
    accountId: accounts[0].id,
    path: exported.derivationPath,
    publicKey: exported.publicKey,
    address: chainIdentity
  })
}
export async function readLedgerProvisioningCredential(walletId: unknown) {
  if (typeof walletId !== 'string' || !(await credentialSession.hasUnlockSession()))
    throw new Error('Unlock the wallet before adding Ledger accounts')
  const storage = new IndexedDbStorageV2Repository()
  const pointer = await storage.getActivePointer()
  const snapshot = pointer ? await storage.getSnapshot(pointer.generationId) : null
  if (
    !snapshot ||
    snapshot.manifest.status !== 'verified' ||
    snapshot.manifest.sourceFingerprint !== pointer?.sourceFingerprint
  )
    throw new Error('Ledger Wallet storage unavailable')
  return readActiveLedgerHardwareCredential(
    new IndexedDbCredentialRepository(),
    snapshot,
    parseKeyDomainId(walletId),
    await credentialSession.getProvisioningPassword()
  )
}
export type RegisteredDevice<Contract extends { requestSignature: unknown }> = {
  resolveAccount: (
    domain: KeyDomainId,
    chainId: ChainId,
    index: number,
    snapshot: StorageV2Snapshot,
    mode?: 'main' | 'private'
  ) => Promise<DeviceAccount>
  requestSignature: Contract['requestSignature']
}
const ledgerNear: RegisteredDevice<NearDevice> = {
  resolveAccount: resolveLedgerSigningAccount,
  requestSignature(request, binding, account) {
    const chainId = binding.scope.chainId
    if (chainId !== 'near:mainnet' && chainId !== 'near:testnet')
      throw new Error('Unexpected NEAR signing network')
    return requestLedgerSignature(
      { ...request, chainId, path: account.path, expectedPublicKey: account.publicKey },
      binding
    )
  }
}
const ledgerSolana: RegisteredDevice<SolanaDevice> = {
  resolveAccount: resolveLedgerSigningAccount,
  requestSignature: (request, binding, account) =>
    requestLedgerSignature(
      {
        ...request,
        chainId: binding.scope.chainId,
        path: account.path,
        expectedPublicKey: account.publicKey
      },
      binding
    )
}

export type HardwareWalletAdapter = {
  readonly zcash?: ZcashDeviceAdapter
  readonly evm?: { sign: DeviceSign; confirmPrivate?: ConfirmEvmPrivate }
  readonly bitcoin?: (
    account: BitcoinSigningAccount,
    options: BitcoinSigningOptions
  ) => BitcoinAccountSigner
  readonly near?: RegisteredDevice<NearDevice> & {
    confirmPrivate?: ConfirmNearPrivate
    privatePath?: (path: string) => string
  }
  readonly solana?: RegisteredDevice<SolanaDevice>
}

const hardwareAdapters = {
  ledger: {
    evm: {
      confirmPrivate: confirmLedgerPrivate,
      sign: (signer, payload, approval) =>
        requestLedgerSignature({ ...payload, ...ledgerIdentity(signer) }, approval)
    },
    bitcoin: ledgerBitcoinSigner,
    zcash: ledgerPcztAdapter(readLedgerProvisioningCredential),
    near: {
      ...ledgerNear,
      confirmPrivate: confirmLedgerNearPrivate,
      privatePath: ledgerNearIncognitoPath
    },
    solana: ledgerSolana
  },
  keystone: {
    zcash: signedPcztAdapter,
    evm: {
      confirmPrivate: confirmKeystonePrivate,
      sign: (signer, payload, approval) =>
        requestKeystoneEvmSignature({ ...payload, ...keystoneIdentity(signer) }, approval)
    }
  }
} as const satisfies Record<keyof typeof hardwareProfiles, HardwareWalletAdapter>

export function bindHardwareAdapters(
  implementations: Readonly<Record<string, HardwareWalletAdapter>>
) {
  const devices = new Map<string, HardwareWalletAdapter>()
  for (const [vendor, adapter] of Object.entries(implementations)) {
    for (const family of Object.keys(adapter)) {
      const capability = deviceOperations(vendor, family)
      if (!capability?.transaction && !capability?.message && !capability?.typedData)
        throw new Error('Unregistered hardware signing capability')
    }
    devices.set(vendor, Object.freeze({ ...adapter }))
  }
  return (vendor: string) => devices.get(vendor)
}

export const signingAdapter = bindHardwareAdapters(hardwareAdapters)
