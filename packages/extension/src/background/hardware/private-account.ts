import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { StorageV2Snapshot } from '@/ports/repositories'
import { hexToBytes } from 'viem'
import { ed25519 } from '@noble/curves/ed25519'
import { base64ToBytes, bytesToBase64 } from '@/lib/bytes'
import { buildNearDeviceCheckPayloads } from '@/infrastructure/keyring/multichain/near-signing-payload'
import {
  readActiveHardwareCredential,
  recoverActiveIncognitoCommit
} from '@/infrastructure/keyring/active-hardware-credential-inventory'
import { commitHardwareAccountBinding } from '@/infrastructure/keyring/hardware-credential-provisioning'
import { isDevelopmentBuild } from '@/config/build-channel'
import { getNearNetworkConfig } from '@/config/networks'
import { parseChainId } from '@/core/chains/registry'
import {
  nearPublicKeyFromImplicitAccountId,
  supportsNearPrivateExecution
} from '@/core/chains/near'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { findNearIncognitoBinding } from '@/core/wallet/hardware-incognito-binding'
import { signingAdapter } from './registry'
import type { ChainAccount } from '@/core/accounts/domain'
import {
  canSetupEvmPrivateAccount,
  supportsHardwarePrivateAccount
} from '@/core/chains/evm/execution-capability'
import { parseStoredHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import {
  findEvmIdentityContext,
  resolveIdentity,
  privateIdentityKind,
  type EvmIdentityContext
} from '@/infrastructure/chains/evm/evm-account-identity'
import {
  HardwareEvmSigningContextResolver,
  provisionHardwarePrivateAccount
} from '@/infrastructure/keyring/hardware-evm-signing-context'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { InFlightRequests } from '@/lib/async-utils'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { withUndeletedWalletAccountMetadata } from '@/lib/wallet-metadata-storage'
import type { AccountNetworksCatalog } from '../account-networks'
import { credentialSession } from '../credential-session'

const keyring = {
  storageRepository: new IndexedDbStorageV2Repository(),
  credentialRepository: new IndexedDbCredentialRepository(),
  credentials: credentialSession,
  network: DEFAULT_NETWORK
} as const
const identities = new HardwareEvmSigningContextResolver(keyring)
const setups = new InFlightRequests<boolean>()

const interrupted = 'Incognito setup was interrupted. Review this action again.'

async function prepareNearIncognito(
  scope: DAppExecutionModeScope,
  catalog: AccountNetworksCatalog | null,
  available: () => boolean,
  epoch: string
) {
  const { chainId } = getNearNetworkConfig(DEFAULT_NETWORK)
  const account = catalog?.accounts.find(item => item.active)
  if (
    !isDevelopmentBuild() ||
    scope.network !== DEFAULT_NETWORK ||
    !available() ||
    !account ||
    account.walletId !== scope.keyDomainId ||
    account.accountId !== scope.accountId ||
    !account.networks.some(entry => entry.chainId === chainId)
  )
    throw new Error(interrupted)
  const snapshot = await readActiveStorageV2Snapshot(keyring.storageRepository)
  const domain = snapshot?.keyDomains.find(item => item.id === scope.keyDomainId)
  if (
    (await credentialSession.getUnlockEpoch()) !== epoch ||
    !snapshot ||
    !domain ||
    domain.source.kind !== 'hardware' ||
    !supportsNearPrivateExecution(domain.source)
  )
    throw new Error(interrupted)
  const adapter = signingAdapter(domain.source.vendor)?.near
  const confirm = adapter?.confirmPrivate
  if (!confirm || !adapter?.privatePath) throw new Error(interrupted)
  const primary = await adapter.resolveAccount(
    domain.id,
    parseChainId(chainId).id,
    account.accountIndex,
    snapshot
  )
  const target = adapter.privatePath(primary.path)
  const pointer = await keyring.storageRepository.getActivePointer()
  if (!pointer || pointer.generationId !== snapshot.manifest.generationId)
    throw new Error(interrupted)
  const nonce = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)))
  const registered = snapshot.chainAccounts.filter(item => item.scope.chainId === chainId)
  if (
    registered.some(item => item.scope.keyDomainId === domain.id && item.derivation.path === target)
  ) {
    throw new Error('NEAR path already registered')
  }
  const validate = async () => {
    const current = await readActiveStorageV2Snapshot(keyring.storageRepository)
    if (
      !current ||
      current.manifest.generationId !== snapshot.manifest.generationId ||
      current.manifest.activeAccount?.keyDomainId !== domain.id ||
      current.manifest.activeAccount.accountId !== scope.accountId ||
      (await credentialSession.getUnlockEpoch()) !== epoch ||
      !available()
    )
      throw new Error(interrupted)
  }
  const key = JSON.stringify([
    'near',
    epoch,
    snapshot.manifest.generationId,
    domain.id,
    scope.accountId
  ])
  return () =>
    setups.get(key) ??
    setups.start([key], () =>
      confirm(
        {
          nonce,
          chainId,
          publicAddress: primary.address,
          publicKey: primary.publicKey,
          publicPath: primary.path,
          accountIndex: account.accountIndex
        },
        validate,
        async (verified, live) => {
          if (
            !verified ||
            typeof verified !== 'object' ||
            !('address' in verified) ||
            typeof verified.address !== 'string' ||
            !('publicKey' in verified) ||
            !('signatures' in verified) ||
            !Array.isArray(verified.signatures) ||
            verified.signatures.length !== 2 ||
            nearPublicKeyFromImplicitAccountId(verified.address) !== verified.publicKey ||
            verified.publicKey === primary.publicKey ||
            registered.some(
              item =>
                item.identity.kind === 'account-identifier' &&
                item.identity.value === verified.address
            )
          ) {
            throw new Error('Invalid NEAR verification result')
          }
          const { address, publicKey, signatures } = verified
          const payloads = await buildNearDeviceCheckPayloads(
            parseChainId(chainId).id,
            account.accountIndex,
            publicKey,
            address,
            nonce
          )
          for (const [index, payload] of payloads.entries()) {
            const digest = await crypto.subtle.digest(
              'SHA-256',
              new Uint8Array(base64ToBytes(payload.payloadBase64))
            )
            const signature = signatures[index]
            if (
              typeof signature !== 'string' ||
              signature.length !== 88 ||
              !ed25519.verify(
                base64ToBytes(signature),
                new Uint8Array(digest),
                hexToBytes(`0x${address}`),
                { zip215: false }
              )
            )
              throw new Error('Invalid NEAR proof')
          }
          const current = async () => {
            await validate()
            if (!live()) throw new Error(interrupted)
          }
          await withUndeletedWalletAccountMetadata(
            domain.id,
            account.accountId,
            DEFAULT_NETWORK,
            async () => {
              await current()
              const password = await credentialSession.getProvisioningPassword()
              const repository = keyring.credentialRepository
              await recoverActiveIncognitoCommit(repository, snapshot, password)
              const credential = await readActiveHardwareCredential(
                repository,
                snapshot,
                domain.id,
                password
              )
              const prior =
                'incognitoBindings' in credential ? (credential.incognitoBindings ?? []) : []
              for (const other of snapshot.keyDomains) {
                if (other.source.kind !== 'hardware' || !other.source.capabilities.includes('near'))
                  continue
                const stored =
                  other.id === domain.id
                    ? credential
                    : await readActiveHardwareCredential(repository, snapshot, other.id, password)
                if (
                  'incognitoBindings' in stored &&
                  stored.incognitoBindings?.some(item => item.address === address)
                )
                  throw new Error('NEAR address already registered')
                if (
                  stored.accountExport.protocol === 'ledger-accounts-v1' &&
                  stored.accountExport.accounts.some(
                    item => item.family === 'near' && item.address === address
                  )
                )
                  throw new Error('NEAR address is Public')
              }
              const updated = parseStoredHardwareCredential({
                ...credential,
                incognitoBindings: [
                  ...prior,
                  {
                    scheme: 'hardware-incognito-near-v1',
                    publicPath: primary.path,
                    publicAddress: primary.address,
                    derivationPath: target,
                    address,
                    publicKey
                  }
                ]
              })
              const saved = await commitHardwareAccountBinding(
                keyring,
                { snapshot, pointer, domain, password },
                updated,
                current
              )
              const reread = await readActiveHardwareCredential(
                repository,
                saved,
                domain.id,
                password
              )
              if (JSON.stringify(updated) !== JSON.stringify(reread))
                throw new Error('NEAR binding was not saved')
            }
          )
          await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
          return true
        }
      )
    )
}

export function isBoundPrivateMove(
  catalog: AccountNetworksCatalog,
  chainId: string,
  recipient: string,
  withdraw: boolean
) {
  const active = catalog.accounts.find(account => account.active)
  if (!active || !supportsHardwarePrivateAccount(active.walletSource)) return false
  const network = active.networks.find(item => item.chainId === chainId)
  const main = network?.addresses.find(item => item.preferredForReceive)?.value
  const bound = network?.privateExecutionAddress
  return Boolean(
    main && bound && (withdraw ? main : bound).toLowerCase() === recipient.toLowerCase()
  )
}

export async function readHardwarePrivateAddress(account: ChainAccount, requireActive = false) {
  const { chainId, keyDomainId, accountId } = account.scope
  if (chainId !== getNearNetworkConfig(DEFAULT_NETWORK).chainId)
    return identities.readPrivateAddress(account, requireActive)
  const epoch = await credentialSession.getUnlockEpoch()
  const snapshot = await readActiveStorageV2Snapshot(keyring.storageRepository)
  if (!epoch || !snapshot || account.identity.kind !== 'account-identifier') return undefined
  if (
    requireActive &&
    (snapshot.manifest.activeAccount?.keyDomainId !== keyDomainId ||
      snapshot.manifest.activeAccount.accountId !== accountId)
  )
    return undefined
  const publicAddress = account.identity.value
  if (
    !snapshot.chainAccounts.some(
      item =>
        item.scope.chainId === chainId &&
        item.scope.keyDomainId === keyDomainId &&
        item.scope.accountId === accountId &&
        item.derivation.path === account.derivation.path &&
        item.identity.kind === 'account-identifier' &&
        item.identity.value === publicAddress
    )
  )
    return undefined
  const password = await credentialSession.getProvisioningPassword()
  const repository = keyring.credentialRepository
  await recoverActiveIncognitoCommit(repository, snapshot, password)
  const credential = await readActiveHardwareCredential(repository, snapshot, keyDomainId, password)
  if (!('incognitoBindings' in credential) || (await credentialSession.getUnlockEpoch()) !== epoch)
    return undefined
  return findNearIncognitoBinding(
    credential.incognitoBindings,
    account.derivation.path,
    publicAddress
  )?.address
}

async function setup(context: EvmIdentityContext, epoch: string, available: () => boolean) {
  const { chainAccount: account, keyDomainSource } = context
  const { keyDomainId, accountId } = account.scope
  const changed = await provisionHardwarePrivateAccount(keyring, account, {
    epoch,
    available,
    enabled: canSetupEvmPrivateAccount(keyDomainSource, DEFAULT_NETWORK),
    withAccountLock: commit =>
      withUndeletedWalletAccountMetadata(keyDomainId, accountId, DEFAULT_NETWORK, commit),
    resolveConfirmation: vendor => signingAdapter(vendor)?.evm?.confirmPrivate
  })
  if (changed) await chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
  return true
}

export async function prepareBoundIncognito(
  scope: DAppExecutionModeScope,
  catalog: AccountNetworksCatalog | null,
  targets: ReadonlyMap<AccountNetworkFamily, ReadonlySet<string>>,
  available: () => boolean
) {
  const epoch = await credentialSession.getUnlockEpoch()
  if (
    !epoch ||
    !available() ||
    scope.network !== DEFAULT_NETWORK ||
    !catalog?.accounts.some(
      item =>
        item.active && item.walletId === scope.keyDomainId && item.accountId === scope.accountId
    )
  )
    throw new Error(interrupted)
  const current = () => available() && scope.network === DEFAULT_NETWORK
  const bind: Partial<
    Record<AccountNetworkFamily, (ids: ReadonlySet<string>) => Promise<boolean>>
  > = {
    evm: async ids => {
      const snapshot = await readActiveStorageV2Snapshot(keyring.storageRepository)
      const context = snapshot && findEvmIdentityContext(snapshot, scope, ids)
      if (!context || privateIdentityKind(context.keyDomainSource) !== 'bound')
        throw new Error(interrupted)
      const key = JSON.stringify([epoch, context.generationId, scope.keyDomainId, scope.accountId])
      return setups.get(key) ?? setups.start([key], () => setup(context, epoch, current))
    },
    near: async () => {
      const start = await prepareNearIncognito(scope, catalog, current, epoch)
      return start()
    }
  }
  const pending = [...targets]
    .filter(([, ids]) => ids.size)
    .sort(([left], [right]) => left.localeCompare(right))
  if (!targets.size || pending.some(([family]) => !bind[family])) throw new Error(interrupted)
  return async () => {
    for (const [family, ids] of pending) {
      if (!current() || (await credentialSession.getUnlockEpoch()) !== epoch)
        throw new Error(interrupted)
      const confirm = bind[family]
      if (!confirm || !(await confirm(ids))) throw new Error(interrupted)
    }
    return true
  }
}

export async function hasBoundIncognito(
  verified: StorageV2Snapshot,
  scope: DAppExecutionModeScope,
  evmIds: ReadonlySet<string>
) {
  const source = verified.keyDomains.find(item => item.id === scope.keyDomainId)?.source
  if (!source || source.kind !== 'hardware') return false

  const near = verified.chainAccounts.find(
    item =>
      item.scope.keyDomainId === scope.keyDomainId &&
      item.scope.accountId === scope.accountId &&
      item.scope.chainId === getNearNetworkConfig(DEFAULT_NETWORK).chainId
  )
  let required = false
  if (near && supportsNearPrivateExecution(source)) {
    required = true
    if (!(await readHardwarePrivateAddress(near))) return false
  }
  if (privateIdentityKind(source) !== 'bound') return required
  const context = findEvmIdentityContext(verified, scope, evmIds)
  if (!context) return required
  return Boolean(await resolveIdentity(context, 'private', { readHardwarePrivateAddress }))
}
