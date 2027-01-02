import {
  isAdapterFamily,
  privateKeyAdapterFamily,
  CHAIN_FAMILY_POLICY,
  type PrivateKeyFamily
} from '@/config/multichain-feature-flags'
import { matchesWalletNetwork } from '@/core/chains/registry/capabilities'
import { resolveEffectiveActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import { readRecord } from '@/lib/record'
import {
  executionCapabilities,
  privateIdentityPolicy,
  unavailable
} from '@/core/accounts/execution-identity'
import type { Network } from '@/types'
import { parseAccountId, type AccountId } from '@/core/accounts/domain'
import type { AccountAddress } from '@/core/chains/contracts/address'
import { addressAdapters } from '@/core/chains/registry/addresses'
import {
  createBuildAddressGatedChainRegistry,
  createInitialProductChainRegistry,
  type AddressGatedChainRegistry,
  type ChainDefinition
} from '@/core/chains/registry'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import {
  parseHardwareCredentialMetadata,
  type HardwareCredentialMetadata
} from '@/core/keyring/domain'
import type { ActiveWalletPresence } from '@/core/wallet/session-end-destination'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getZcashAccountIndexFromPath } from '@/lib/zcash-derivation'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { parseStorageV2GenerationId } from '@/infrastructure/persistence/schema'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'

const ADDRESS_PRIVACY = new Set(['transparent', 'shielded', 'mixed'])

export type AccountNetworkAddressView = AccountAddress

export interface AccountNetworkView {
  readonly chain: ChainDefinition
  readonly addresses: readonly AccountNetworkAddressView[]
  readonly accountDerivationPath?: string
  readonly privateExecutionAddress?: string
}

export interface AccountNetworksView {
  readonly walletId: KeyDomainId
  readonly walletDisplayName: string
  readonly walletCreatedAt?: number
  readonly walletSource:
    | Readonly<{ readonly kind: 'software' }>
    | Readonly<{
        readonly kind: 'private-key'
        readonly chainFamily: PrivateKeyFamily
        readonly bitcoinNetwork?: 'mainnet' | 'testnet'
      }>
    | Readonly<{
        readonly kind: 'hardware'
        readonly hardware: HardwareCredentialMetadata
        readonly confidentialPrincipal?: 'evm' | 'near'
      }>
  readonly accountId: AccountId
  readonly accountDisplayName: string
  readonly accountIndex: number
  readonly active: boolean
  readonly networks: readonly AccountNetworkView[]
}

export interface AccountNetworksCatalogView {
  readonly generationId: StorageV2GenerationId
  readonly mainKeyDomainId: KeyDomainId | null
  readonly accounts: readonly AccountNetworksView[]
}

export function projectSelectedAccount(
  catalog: AccountNetworksCatalogView,
  target: { walletId: string; accountId: string },
  selection: { sourceGenerationId: unknown; generationId: unknown }
): AccountNetworksCatalogView | null {
  if (
    selection.sourceGenerationId !== catalog.generationId ||
    selection.generationId === catalog.generationId
  )
    return null
  const selected = catalog.accounts.find(
    account => account.walletId === target.walletId && account.accountId === target.accountId
  )
  if (!selected || selected.active) return null
  let generationId: StorageV2GenerationId
  try {
    generationId = parseStorageV2GenerationId(selection.generationId)
  } catch {
    return null
  }
  return Object.freeze({
    ...catalog,
    generationId,
    accounts: Object.freeze(
      catalog.accounts.map(account =>
        account.active || account === selected
          ? Object.freeze({ ...account, active: account === selected })
          : account
      )
    )
  })
}

export function getNetworkExecutionCapabilities(
  account: AccountNetworksView | null | undefined,
  chainId: string | undefined,
  mode: 'main' | 'private',
  network: Network = DEFAULT_NETWORK
) {
  const entry = account?.networks.find(item => item.chain.id === chainId)
  return account && entry
    ? executionCapabilities(
        account,
        entry.chain,
        mode,
        network,
        mode === 'private' && hasPrivateAddress(entry)
      )
    : unavailable
}

type PrivateNetwork = AccountNetworkView & { readonly privateExecutionAddress: string }

function hasPrivateAddress(entry: AccountNetworkView): entry is PrivateNetwork {
  return (
    privateIdentityPolicy(entry.chain)?.isAddress(
      entry.privateExecutionAddress,
      entry.addresses
    ) === true
  )
}

function projectIncognito(account: AccountNetworksView | null | undefined, network: Network) {
  const networks: PrivateNetwork[] = []
  const transactionNetworks: PrivateNetwork[] = []
  const transferNetworks: PrivateNetwork[] = []
  let canSetup = false
  let hasNetwork = false
  let requiresBinding = false
  let missingBinding = false
  if (account) {
    for (const entry of account.networks) {
      if (!matchesWalletNetwork(entry.chain.network.kind, network)) continue
      const policy = privateIdentityPolicy(entry.chain)
      if (!policy) continue
      hasNetwork = true
      const eligible = policy.canSetup(account, network)
      canSetup ||= eligible
      const kind = policy.kind(account)
      requiresBinding ||= kind === 'bound'
      if (kind === 'unavailable') continue
      if (!hasPrivateAddress(entry)) {
        missingBinding ||= kind === 'bound' && eligible
        continue
      }
      networks.push(entry)
      if (
        policy.transfer === 'direct' &&
        network === 'mainnet' &&
        entry.addresses.some(address => address.preferredForReceive) &&
        executionCapabilities(account, entry.chain, 'main', network, true).transaction
      )
        transferNetworks.push(entry)
      if (executionCapabilities(account, entry.chain, 'private', network, true).transaction)
        transactionNetworks.push(entry)
    }
  }
  const addFamily =
    !hasNetwork &&
    account?.walletSource.kind === 'software' &&
    account.networks.every(entry => matchesWalletNetwork(entry.chain.network.kind, network))
      ? createBuildAddressGatedChainRegistry(createInitialProductChainRegistry(network))
          .list()
          .find(chain => privateIdentityPolicy(chain)?.canSetup(account, network))?.family
      : undefined
  return Object.freeze({
    canSetup,
    available: networks.length > 0,
    hasNetwork,
    requiresBinding,
    canExtend: account?.active === true && networks.length > 0 && missingBinding,
    addFamily,
    networks: Object.freeze(networks),
    transactionNetworks: Object.freeze(transactionNetworks),
    transferNetworks: Object.freeze(transferNetworks)
  })
}

const projections = new WeakMap<
  AccountNetworksView,
  { network: Network; value: ReturnType<typeof projectIncognito> }
>()
const emptyIncognito = projectIncognito(null, DEFAULT_NETWORK)

export function getIncognito(
  account: AccountNetworksView | null | undefined,
  network: Network = DEFAULT_NETWORK
) {
  if (!account) return emptyIncognito
  const cached = projections.get(account)
  if (cached?.network === network) return cached.value
  const value = projectIncognito(account, network)
  if (Object.isFrozen(account)) projections.set(account, { network, value })
  return value
}

export type AccountNetworksRuntimeMessenger = (
  message: Readonly<Record<string, unknown>>
) => Promise<unknown>

interface AccountNetworksCatalogOptions {
  readonly deriveMissingAddresses?: boolean
}

export class AccountNetworksClientError extends Error {
  constructor(
    readonly code: 'invalid-response' | 'unavailable',
    message: string
  ) {
    super(message)
    this.name = 'AccountNetworksClientError'
  }
}

function assertExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
  label: string
): void {
  if (
    Object.keys(value).length !== keys.length ||
    keys.some(key => !Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new Error(`${label} has invalid fields`)
  }
}

function parseAddress(value: unknown, chain: ChainDefinition): AccountNetworkAddressView {
  const address = readRecord(value, 'Account network Address')
  assertExactKeys(
    address,
    ['value', 'scheme', 'privacy', 'preferredForReceive'],
    'Account network Address'
  )
  if (
    typeof address.value !== 'string' ||
    address.value.length === 0 ||
    address.value.length > 512 ||
    typeof address.scheme !== 'string' ||
    !chain.capabilities.address.addressSchemes.includes(address.scheme) ||
    typeof address.privacy !== 'string' ||
    !ADDRESS_PRIVACY.has(address.privacy) ||
    typeof address.preferredForReceive !== 'boolean'
  ) {
    throw new Error('Invalid Account network Address')
  }

  if (!isAdapterFamily(chain.family)) throw new Error('Unsupported Account network family')
  addressAdapters[chain.family].validateAddress(address.value, chain, address.scheme)

  return Object.freeze({
    value: address.value,
    scheme: address.scheme,
    privacy: address.privacy as AccountNetworkAddressView['privacy'],
    preferredForReceive: address.preferredForReceive
  })
}

function parseNetwork(value: unknown, chains: AddressGatedChainRegistry): AccountNetworkView {
  const network = readRecord(value, 'Account network')
  const hasPrivateExecutionAddress = Object.prototype.hasOwnProperty.call(
    network,
    'privateExecutionAddress'
  )
  const hasAccountDerivationPath = Object.prototype.hasOwnProperty.call(
    network,
    'accountDerivationPath'
  )
  assertExactKeys(
    network,
    [
      'chainId',
      'addresses',
      ...(hasPrivateExecutionAddress ? ['privateExecutionAddress'] : []),
      ...(hasAccountDerivationPath ? ['accountDerivationPath'] : [])
    ],
    'Account network'
  )
  if (typeof network.chainId !== 'string' || !Array.isArray(network.addresses)) {
    throw new Error('Invalid Account network')
  }
  if (network.addresses.length === 0 || network.addresses.length > 8) {
    throw new Error('Invalid Account network Address count')
  }
  const chain = chains.resolve(network.chainId)
  if (
    hasAccountDerivationPath &&
    (chain.family !== 'zcash' ||
      getZcashAccountIndexFromPath(
        chain.network.kind === 'mainnet' ? 'mainnet' : 'testnet',
        network.accountDerivationPath
      ) === null)
  ) {
    throw new Error('Invalid Zcash account derivation path')
  }
  const addresses = network.addresses.map(address => parseAddress(address, chain))
  if (new Set(addresses.map(address => address.value)).size !== addresses.length) {
    throw new Error('Duplicate Account network Address')
  }
  if (!addresses.some(address => address.preferredForReceive)) {
    throw new Error('Account network has no preferred receive Address')
  }
  let privateExecutionAddress: string | undefined
  if (hasPrivateExecutionAddress) {
    const value = network.privateExecutionAddress
    if (!privateIdentityPolicy(chain)?.isAddress(value, addresses))
      throw new Error('Invalid Confidential address')
    privateExecutionAddress = value
  }
  return Object.freeze({
    chain,
    addresses: Object.freeze(addresses),
    ...(hasAccountDerivationPath
      ? { accountDerivationPath: network.accountDerivationPath as string }
      : {}),
    ...(privateExecutionAddress === undefined ? {} : { privateExecutionAddress })
  })
}

function parseCatalog(
  value: unknown,
  chains: AddressGatedChainRegistry
): AccountNetworksCatalogView | null {
  try {
    const response = readRecord(value, 'Account networks response')
    if (Object.prototype.hasOwnProperty.call(response, 'error')) {
      assertExactKeys(response, ['error'], 'Account networks error response')
      if (response.error !== 'Account networks unavailable') {
        throw new Error('Invalid Account networks error')
      }
      throw new AccountNetworksClientError('unavailable', 'Account networks are unavailable')
    }
    assertExactKeys(response, ['result'], 'Account networks result response')
    if (response.result === null) return null

    const catalog = readRecord(response.result, 'Account networks catalog')
    assertExactKeys(
      catalog,
      ['generationId', 'mainKeyDomainId', 'accounts'],
      'Account networks catalog'
    )
    const mainKeyDomainId =
      catalog.mainKeyDomainId === null ? null : parseKeyDomainId(catalog.mainKeyDomainId)
    if (!Array.isArray(catalog.accounts) || catalog.accounts.length > 100) {
      throw new Error('Invalid Account networks catalog size')
    }

    const accountKeys = new Set<string>()
    const accounts = catalog.accounts.map(value => {
      const account = readRecord(value, 'Account networks entry')
      assertExactKeys(
        account,
        [
          'walletId',
          'walletDisplayName',
          ...(Object.prototype.hasOwnProperty.call(account, 'walletCreatedAt')
            ? ['walletCreatedAt']
            : []),
          'walletSource',
          'accountId',
          'accountDisplayName',
          'accountIndex',
          'active',
          'networks'
        ],
        'Account networks entry'
      )
      if (!Array.isArray(account.networks) || account.networks.length > 64) {
        throw new Error('Invalid Account network count')
      }
      const walletId = parseKeyDomainId(account.walletId)
      const accountId = parseAccountId(account.accountId)
      if (
        typeof account.walletDisplayName !== 'string' ||
        account.walletDisplayName.length === 0 ||
        account.walletDisplayName.length > 128 ||
        account.walletDisplayName.trim() !== account.walletDisplayName ||
        (account.walletCreatedAt !== undefined &&
          (!Number.isSafeInteger(account.walletCreatedAt) ||
            (account.walletCreatedAt as number) < 0)) ||
        typeof account.accountDisplayName !== 'string' ||
        account.accountDisplayName.length === 0 ||
        account.accountDisplayName.length > 128 ||
        account.accountDisplayName.trim() !== account.accountDisplayName ||
        !Number.isSafeInteger(account.accountIndex) ||
        (account.accountIndex as number) < 0 ||
        typeof account.active !== 'boolean'
      ) {
        throw new Error('Invalid Account networks metadata')
      }
      const source = readRecord(account.walletSource, 'Account network Wallet source')
      let walletSource: AccountNetworksView['walletSource']
      if (source.kind === 'software') {
        assertExactKeys(source, ['kind'], 'Account network Wallet source')
        walletSource = Object.freeze({ kind: 'software' })
      } else if (source.kind === 'private-key') {
        const adapter = privateKeyAdapterFamily(source.chainFamily)
        const chainFamily = adapter && CHAIN_FAMILY_POLICY[adapter].privateKey
        if (!chainFamily) throw new Error('Invalid private-key Wallet source')
        if (chainFamily !== 'bip122') {
          assertExactKeys(source, ['kind', 'chainFamily'], 'Account network Wallet source')
          walletSource = Object.freeze({
            kind: 'private-key',
            chainFamily
          })
        } else {
          assertExactKeys(
            source,
            ['kind', 'chainFamily', 'bitcoinNetwork'],
            'Account network Wallet source'
          )
          if (source.bitcoinNetwork !== 'mainnet' && source.bitcoinNetwork !== 'testnet') {
            throw new Error('Invalid private-key Wallet source')
          }
          walletSource = Object.freeze({
            kind: 'private-key',
            chainFamily: 'bip122',
            bitcoinNetwork: source.bitcoinNetwork
          })
        }
      } else if (source.kind === 'hardware') {
        const principalPresent = Object.prototype.hasOwnProperty.call(
          source,
          'confidentialPrincipal'
        )
        assertExactKeys(
          source,
          principalPresent ? ['kind', 'hardware', 'confidentialPrincipal'] : ['kind', 'hardware'],
          'Account network Wallet source'
        )
        const confidentialPrincipal = source.confidentialPrincipal
        if (
          principalPresent &&
          confidentialPrincipal !== 'evm' &&
          confidentialPrincipal !== 'near'
        ) {
          throw new Error('Invalid Account network Wallet source')
        }
        walletSource = Object.freeze({
          kind: 'hardware',
          hardware: parseHardwareCredentialMetadata(source.hardware),
          ...(principalPresent
            ? { confidentialPrincipal: confidentialPrincipal as 'evm' | 'near' }
            : {})
        })
      } else {
        throw new Error('Invalid Account network Wallet source')
      }
      const key = `${walletId}:${accountId}`
      if (accountKeys.has(key)) throw new Error('Duplicate Account networks entry')
      accountKeys.add(key)

      const networks = account.networks.map(network => parseNetwork(network, chains))
      if (new Set(networks.map(network => network.chain.id)).size !== networks.length) {
        throw new Error('Duplicate Account network chain')
      }
      return Object.freeze({
        walletId,
        walletDisplayName: account.walletDisplayName,
        ...(account.walletCreatedAt === undefined
          ? {}
          : { walletCreatedAt: account.walletCreatedAt as number }),
        walletSource,
        accountId,
        accountDisplayName: account.accountDisplayName,
        accountIndex: account.accountIndex as number,
        active: account.active,
        networks: Object.freeze(networks)
      })
    })

    if (accounts.filter(account => account.active).length > 1) {
      throw new Error('Account networks catalog has multiple active Accounts')
    }

    return Object.freeze({
      generationId: parseStorageV2GenerationId(catalog.generationId),
      mainKeyDomainId,
      accounts: Object.freeze(accounts)
    })
  } catch (error) {
    if (error instanceof AccountNetworksClientError) throw error
    throw new AccountNetworksClientError('invalid-response', 'Invalid Account networks response')
  }
}

export function createAccountNetworksClient(
  sendMessage: AccountNetworksRuntimeMessenger,
  chains: AddressGatedChainRegistry
) {
  return Object.freeze({
    getCatalog: async ({
      deriveMissingAddresses
    }: AccountNetworksCatalogOptions = {}): Promise<AccountNetworksCatalogView | null> => {
      const response = await sendMessage({
        type: 'GET_ACCOUNT_NETWORKS',
        ...(deriveMissingAddresses === undefined ? {} : { deriveMissingAddresses })
      })
      return parseCatalog(response, chains)
    }
  })
}

let productionClient: ReturnType<typeof createAccountNetworksClient> | undefined
let productionRegistry: { key: string; chains: AddressGatedChainRegistry } | undefined
let catalogRevision = 0
let catalogListenerInstalled = false
interface CachedAccountNetworksCatalog {
  scope: string
  registryKey: string
  value: AccountNetworksCatalogView
}
let cachedCatalog: CachedAccountNetworksCatalog | null = null
let cachedPublicCatalog: CachedAccountNetworksCatalog | null = null

function observeCatalogInvalidation() {
  if (catalogListenerInstalled) return
  catalogListenerInstalled = true
  // This cache belongs to the extension page, including gaps between route mounts.
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'service-worker') return
    if (
      typeof message !== 'object' ||
      message === null ||
      (message as { type?: unknown }).type !== 'ACCOUNT_CONTEXT_CHANGED'
    )
      return
    cachedCatalog = null
    cachedPublicCatalog = null
    catalogRevision++
  })
}

export function resolveProductionChains(): AddressGatedChainRegistry {
  const settings = getActiveChainEndpointSettings()
  const key = JSON.stringify([DEFAULT_NETWORK, __ENABLED_CHAIN_FEATURE_FLAGS__, settings])
  if (productionRegistry?.key === key) return productionRegistry.chains
  const catalog = resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings)
  const custom = catalog.filter(network => network.source === 'custom')
  const chains = createBuildAddressGatedChainRegistry(
    createInitialProductChainRegistry(DEFAULT_NETWORK, custom)
  )
  productionRegistry = { key, chains }
  productionClient = undefined
  return chains
}

function parseActiveWalletPresence(response: unknown): ActiveWalletPresence {
  if (
    typeof response !== 'object' ||
    response === null ||
    Array.isArray(response) ||
    typeof (response as { hasWallet?: unknown }).hasWallet !== 'boolean' ||
    typeof (response as { wiping?: unknown }).wiping !== 'boolean'
  ) {
    throw new AccountNetworksClientError('unavailable', 'Wallet status unavailable')
  }
  return {
    hasWallet: (response as { hasWallet: boolean }).hasWallet,
    wiping: (response as { wiping: boolean }).wiping
  }
}

export const accountNetworksClient = Object.freeze({
  hasWallet: async (): Promise<boolean> => {
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'GET_ACTIVE_WALLET_PRESENCE'
    })
    return parseActiveWalletPresence(response).hasWallet
  },
  readPresence: async (): Promise<ActiveWalletPresence> => {
    const response: unknown = await chrome.runtime.sendMessage({
      type: 'GET_ACTIVE_WALLET_PRESENCE'
    })
    return parseActiveWalletPresence(response)
  },
  readCachedCatalog: (scope: string): AccountNetworksCatalogView | null => {
    observeCatalogInvalidation()
    return cachedCatalog?.scope === scope &&
      cachedCatalog.registryKey === JSON.stringify(getActiveChainEndpointSettings())
      ? cachedCatalog.value
      : null
  },
  readCachedPublicCatalog: (scope: string): AccountNetworksCatalogView | null => {
    observeCatalogInvalidation()
    return cachedPublicCatalog?.scope === scope &&
      cachedPublicCatalog.registryKey === JSON.stringify(getActiveChainEndpointSettings())
      ? cachedPublicCatalog.value
      : null
  },
  getCatalog: async (options: AccountNetworksCatalogOptions & { readonly scope?: string } = {}) => {
    observeCatalogInvalidation()
    const revision = catalogRevision
    const registryKey = JSON.stringify(getActiveChainEndpointSettings())
    const chains = resolveProductionChains()
    if (!productionClient) {
      productionClient = createAccountNetworksClient(
        message => chrome.runtime.sendMessage(message),
        chains
      )
    }
    const result = await productionClient.getCatalog(options)
    const { scope, deriveMissingAddresses } = options
    const active = result?.accounts.find(account => account.active)
    if (revision === catalogRevision) {
      const entry =
        result && active
          ? {
              scope: `${DEFAULT_NETWORK}:${active.walletId}:${active.accountId}`,
              registryKey,
              value: result
            }
          : null
      if (deriveMissingAddresses === false) {
        cachedPublicCatalog = entry
      } else if (scope) {
        cachedCatalog = entry?.scope === scope ? entry : null
      }
    }
    return result
  }
})

export function resolveEffectiveAccountNetworks(
  accounts: readonly AccountNetworksView[],
  currentWalletId: string | null,
  currentAccountId: string | null
): AccountNetworksView | null {
  const identity = resolveEffectiveActiveAccountIdentity({
    currentWalletId,
    currentAccountId,
    nativeAccount: accounts.find(account => account.active) ?? null
  })
  return (
    accounts.find(
      account => account.walletId === identity?.walletId && account.accountId === identity.accountId
    ) ?? null
  )
}
