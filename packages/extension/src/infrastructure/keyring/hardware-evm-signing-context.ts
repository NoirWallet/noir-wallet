import { chainAccountsEqual, type ChainAccount } from '@/core/accounts/domain'
import type { KeyDomainSource } from '@/core/keyring/domain'
import { registeredCredentials } from '@/core/keyring/domain/hardware-capabilities'
import { publicKeyToAddress } from 'viem/accounts'
import { evmPathFields } from '@/core/chains/evm/derivation-path'
import type { HardwareIncognitoBinding } from '@/core/wallet/hardware-incognito-binding'
import { HARDWARE_INCOGNITO_SCHEME } from '@/core/wallet/hardware-incognito-path'
import {
  type KeystoneMultiAccountsExport,
  parseStoredHardwareCredential
} from '@/core/wallet/hardware-wallet-data'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import {
  deriveKeystoneIncognito,
  projectKeystoneMultiCoinAccounts
} from '@/lib/keystone/public-account-projection'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type {
  StorageV2ReadRepository,
  StorageV2Repository
} from '@/core/storage/storage-v2-repository'
import {
  readActiveHardwareCredential,
  recoverActiveIncognitoCommit
} from './active-hardware-credential-inventory'
import { commitHardwareAccountBinding } from './hardware-credential-provisioning'

export function assertEvmDerivationSource(account: ChainAccount, source: KeyDomainSource) {
  if (
    evmPathFields(account.derivation.path)?.legacy &&
    (source.kind !== 'hardware' || source.vendor !== 'ledger')
  ) {
    throw new Error('Ledger legacy EVM path requires a Ledger KeyDomain')
  }
}

export interface HardwareEvmSigningContextResolverOptions {
  readonly storageRepository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
  readonly credentialRepository: CredentialRepository
  readonly credentials: {
    getUnlockEpoch(): Promise<string | null>
    getProvisioningPassword(): Promise<string>
  }
  readonly network: 'mainnet' | 'testnet'
}

async function authenticateHardwareEvmAccount(
  options: HardwareEvmSigningContextResolverOptions,
  chainAccount: ChainAccount,
  requireActive: boolean
) {
  const { credentials, storageRepository, credentialRepository } = options
  const epoch = await credentials.getUnlockEpoch()
  if (!epoch) throw new Error('Wallet is locked')
  const pointer = await storageRepository.getActivePointer()
  if (!pointer) throw new Error('Storage V2 is not active')
  const snapshot = await storageRepository.getSnapshot(pointer.generationId)
  const registered = snapshot?.chainAccounts.filter(candidate => candidate.id === chainAccount.id)
  if (
    !snapshot ||
    snapshot.manifest.status !== 'verified' ||
    snapshot.manifest.generationId !== pointer.generationId ||
    snapshot.manifest.sourceFingerprint !== pointer.sourceFingerprint ||
    !chainAccount.scope.chainId.startsWith('eip155:') ||
    (requireActive &&
      (snapshot.manifest.activeAccount?.keyDomainId !== chainAccount.scope.keyDomainId ||
        snapshot.manifest.activeAccount.accountId !== chainAccount.scope.accountId)) ||
    registered?.length !== 1 ||
    !chainAccountsEqual(registered[0], chainAccount)
  ) {
    throw new Error('Active EVM ChainAccount metadata mismatch')
  }
  const domains = snapshot.keyDomains.filter(
    candidate => candidate.id === chainAccount.scope.keyDomainId
  )
  if (
    domains.length !== 1 ||
    domains[0].source.kind !== 'hardware' ||
    !domains[0].source.capabilities.includes('evm')
  ) {
    throw new Error('Active hardware Wallet has no EVM capability')
  }
  assertEvmDerivationSource(chainAccount, domains[0].source)
  const password = await credentials.getProvisioningPassword()
  await recoverActiveIncognitoCommit(credentialRepository, snapshot, password)
  const credential = await readActiveHardwareCredential(
    credentialRepository,
    snapshot,
    domains[0].id,
    password
  )
  const assertCurrent = async () => {
    const current = await storageRepository.getActivePointer()
    if (
      current?.generationId !== pointer.generationId ||
      current.sourceFingerprint !== pointer.sourceFingerprint ||
      (await credentials.getUnlockEpoch()) !== epoch
    ) {
      throw new Error('Hardware EVM account or session changed')
    }
  }
  await assertCurrent()
  const binding = parseEvmAccountBinding(registered[0], registered[0].scope.chainId)
  const address = binding.address.toLowerCase()
  const derivationPath = registered[0].derivation.path
  const incognito =
    'incognitoBindings' in credential
      ? credential.incognitoBindings?.find(
          item => item.publicPath === derivationPath && item.publicAddress === address
        )
      : undefined
  const context = {
    snapshot,
    pointer,
    domain: domains[0],
    password,
    epoch,
    assertCurrent,
    credential,
    private: incognito
  }
  if (
    credential.vendor === 'keystone' &&
    credential.accountExport.protocol === 'crypto-multi-accounts-v1'
  ) {
    const accountExport = credential.accountExport
    const matches = projectKeystoneMultiCoinAccounts(
      { type: 'multi-accounts', ...accountExport },
      options.network
    ).filter(
      account =>
        account.family === 'evm' &&
        account.accountIndex === binding.addressIndex &&
        account.derivationPath === derivationPath &&
        account.identity.toLowerCase() === address
    )
    if (matches.length !== 1)
      throw new Error('EVM account does not match the authenticated Keystone export')
    return {
      ...context,
      vendor: credential.vendor,
      accountExport,
      main: { address, derivationPath }
    }
  }
  const readKey = registeredCredentials(credential.vendor)?.evmPublicKey
  if (readKey) {
    const publicKey = readKey(credential, derivationPath, address)
    if (
      !/^0x04[\da-fA-F]{128}$/.test(publicKey) ||
      publicKeyToAddress(publicKey as `0x${string}`).toLowerCase() !== address
    )
      throw new Error('EVM account does not match the authenticated device export')
    return { ...context, vendor: credential.vendor, main: { address, derivationPath, publicKey } }
  }
  if (credential.vendor !== 'ledger' || credential.firmwareProfile !== 'multi-app') {
    throw new Error('Hardware credential has no EVM capability')
  }
  const matches = credential.accountExport.accounts.filter(
    account =>
      account.family === 'evm' &&
      account.derivationPath === derivationPath &&
      account.address.toLowerCase() === address
  )
  if (matches.length !== 1 || matches[0].family !== 'evm')
    throw new Error('EVM account does not match the authenticated Ledger export')
  return {
    ...context,
    vendor: credential.vendor,
    main: { address, derivationPath, publicKey: matches[0].publicKey }
  }
}

export class HardwareEvmSigningContextResolver {
  constructor(private readonly options: HardwareEvmSigningContextResolverOptions) {}

  async readPrivateAddress(chainAccount: ChainAccount, requireActive = false) {
    const context = await authenticateHardwareEvmAccount(this.options, chainAccount, requireActive)
    return context.private?.address
  }

  async resolve(chainAccount: ChainAccount, mode: 'main' | 'private' = 'main') {
    if (mode !== 'main' && mode !== 'private') throw new Error('Invalid EVM execution mode')
    const context = await authenticateHardwareEvmAccount(this.options, chainAccount, true)
    if (!context[mode]) throw new Error('Hardware Incognito is not configured')
    if ('accountExport' in context) {
      const { address, derivationPath } = context[mode]
      return Object.freeze({
        vendor: context.vendor,
        address,
        derivationPath,
        masterFingerprintHex: context.accountExport.masterFingerprintHex
      })
    }
    const { address, derivationPath, publicKey } = context[mode]
    return Object.freeze({ vendor: context.vendor, address, derivationPath, publicKey })
  }
}

type Validate = () => Promise<void>
type AccountContext = Awaited<ReturnType<typeof authenticateHardwareEvmAccount>>
type KeystoneCandidate = NonNullable<ReturnType<typeof deriveKeystoneIncognito>>
type ConfirmedAccount = Pick<HardwareIncognitoBinding, 'derivationPath' | 'address' | 'publicKey'>

export type ConfirmEvmPrivate = (input: {
  account: ChainAccount
  main: Pick<ConfirmedAccount, 'address' | 'derivationPath'>
  accountExport?: KeystoneMultiAccountsExport
  validate: Validate
  startChallenge: () => number
}) => Promise<ConfirmedAccount>

export function keystonePrivateConfirmation(
  scan: (validate: Validate) => Promise<KeystoneMultiAccountsExport>,
  confirm: (
    account: ChainAccount,
    candidate: KeystoneCandidate,
    validate: Validate,
    expiresAt: number
  ) => Promise<void>
): ConfirmEvmPrivate {
  return async ({ account, main, accountExport, validate, startChallenge }) => {
    if (!accountExport) throw new Error('Missing authenticated Keystone export')
    const derive = (source: KeystoneMultiAccountsExport) =>
      deriveKeystoneIncognito(source, main.derivationPath, main.address)
    let candidate = derive(accountExport)
    if (!candidate) {
      const scanned = await scan(validate)
      await validate()
      if (scanned.masterFingerprintHex !== accountExport.masterFingerprintHex)
        throw new Error('Keystone master fingerprint mismatch')
      candidate = derive(scanned)
      if (!candidate)
        throw new Error('Scan a Keystone export containing both the Public and Incognito EVM keys')
    }
    const expiresAt = startChallenge()
    await confirm(account, candidate, validate, expiresAt)
    return candidate
  }
}

interface AccountSetup {
  epoch: string
  enabled: boolean
  available: () => boolean
  withAccountLock: (commit: Validate) => Promise<void>
  resolveConfirmation: (vendor: string) => ConfirmEvmPrivate | undefined
}

async function assertAvailableAddress(
  repository: CredentialRepository,
  context: AccountContext,
  address: string
) {
  const { snapshot, domain, password } = context
  if (
    snapshot.chainAccounts.some(
      account =>
        account.scope.chainId.startsWith('eip155:') &&
        account.identity.value.toLowerCase() === address
    )
  ) {
    throw new Error('Incognito address is already registered as Public')
  }
  for (const other of snapshot.keyDomains) {
    if (
      other.id === domain.id ||
      other.source.kind !== 'hardware' ||
      !other.source.capabilities.includes('evm')
    )
      continue
    const credential = await readActiveHardwareCredential(repository, snapshot, other.id, password)
    if (
      'incognitoBindings' in credential &&
      credential.incognitoBindings?.some(binding => binding.address === address)
    ) {
      throw new Error('Incognito address is already registered')
    }
  }
}

export async function provisionHardwarePrivateAccount(
  options: HardwareEvmSigningContextResolverOptions & { storageRepository: StorageV2Repository },
  account: ChainAccount,
  setup: AccountSetup
) {
  const context = await authenticateHardwareEvmAccount(options, account, true)
  const { main, credential } = context
  let expiresAt: number | undefined
  const validate = async () => {
    if (!setup.available() || context.epoch !== setup.epoch)
      throw new Error('Hardware account changed')
    await context.assertCurrent()
    if (expiresAt !== undefined && Date.now() >= expiresAt)
      throw new Error('Hardware confirmation expired')
  }
  await validate()
  if (context.private) return false
  if (!setup.enabled || options.network !== 'mainnet')
    throw new Error('Hardware Incognito setup is unavailable')
  const confirm = setup.resolveConfirmation(context.vendor)
  if (!confirm) throw new Error('Hardware Incognito setup is unavailable')
  const confirmed = await confirm({
    account,
    main,
    validate,
    accountExport: 'accountExport' in context ? context.accountExport : undefined,
    startChallenge: () => (expiresAt ??= Date.now() + 5 * 60_000)
  })
  await validate()
  const prior = 'incognitoBindings' in credential ? (credential.incognitoBindings ?? []) : []
  const updated = parseStoredHardwareCredential({
    ...credential,
    incognitoBindings: [
      ...prior,
      {
        scheme: HARDWARE_INCOGNITO_SCHEME,
        publicPath: main.derivationPath,
        publicAddress: main.address,
        derivationPath: confirmed.derivationPath,
        address: confirmed.address,
        publicKey: confirmed.publicKey
      }
    ]
  })
  await setup.withAccountLock(async () => {
    await validate()
    await assertAvailableAddress(
      options.credentialRepository,
      context,
      confirmed.address.toLowerCase()
    )
    const target = await commitHardwareAccountBinding(options, context, updated, validate)
    const persisted = await readActiveHardwareCredential(
      options.credentialRepository,
      target,
      context.domain.id,
      context.password
    )
    if (JSON.stringify(persisted) !== JSON.stringify(updated))
      throw new Error('Hardware Incognito persistence failed')
  })
  return true
}
