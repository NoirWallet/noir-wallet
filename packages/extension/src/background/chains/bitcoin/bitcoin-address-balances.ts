import {
  calculateBitcoinBalances,
  reservedBitcoinOutpoints,
  type BitcoinAddressBalanceCatalog
} from '@/core/chains/bitcoin/address-balances'
import { getBitcoinNetworkConfig } from '@/config/networks'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import {
  bitcoinDiscoveryAddressTypeComplete,
  IndexedDbBitcoinDiscoveryRepository,
  IndexedDbBitcoinInputReservationRepository,
  isActiveBitcoinAddressObservation,
  bitcoinDiscoveryAccountRoot,
  loadActiveBitcoinDiscoveryContext,
  parseBitcoinAddressType,
  type BitcoinInputReservationRepository,
  type BitcoinDiscoveryState
} from '@/infrastructure/chains/bitcoin'
import { bitcoinAccountRootFromPath } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-model'
import { isFixedSingleAddressBitcoinCheckpoint } from '@/infrastructure/chains/bitcoin/bitcoin-discovery-persistence-model'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import type { KeyDomainSource } from '@/core/keyring/domain'
import { isStoredAccountNetworkEnabledForSource } from '@/lib/wallet-metadata-storage'
import { useWalletStore } from '@/store/wallet-store'
import {
  DEFAULT_BITCOIN_ADDRESS_TYPE,
  getBitcoinAccountPreferences,
  type BitcoinAccountPreferencesRepository
} from './bitcoin-account-preferences'
import { scanBackgroundBitcoinAddressType } from './bitcoin-transfer'

export function projectBitcoinAddressBalanceCatalog(
  state: BitcoinDiscoveryState,
  unavailableOutpoints: ReadonlySet<string> = new Set(),
  activeAddressType: BitcoinSupportedAddressType = DEFAULT_BITCOIN_ADDRESS_TYPE,
  accountRoot?: string
): BitcoinAddressBalanceCatalog {
  if (
    accountRoot !== undefined &&
    bitcoinAccountRootFromPath(
      state.chainAccount.derivation.path,
      state.chainAccount.scope.chainId,
      'p2wpkh',
      false,
      0
    ) !== accountRoot
  ) {
    throw new Error('Bitcoin balance scope does not match the active account')
  }
  const { confirmed, available, pending, entries } = calculateBitcoinBalances(
    state.observations.filter(observation =>
      isActiveBitcoinAddressObservation(observation, activeAddressType, accountRoot)
    ),
    unavailableOutpoints
  )
  const addresses = entries.map(({ observation, ...totals }) =>
    Object.freeze({
      value: observation.derived.address,
      addressType: observation.derived.addressType,
      addressScheme: observation.derived.addressScheme,
      change: observation.derived.change,
      addressIndex: observation.derived.addressIndex,
      derivationPath: observation.derived.derivationPath,
      used: observation.activity.used,
      ...totals,
      utxoCount: observation.utxos.length
    })
  )

  return Object.freeze({
    walletId: state.chainAccount.scope.keyDomainId,
    accountId: state.chainAccount.scope.accountId,
    accountIndex: state.accountIndex,
    accountDerivationPath: state.chainAccount.derivation.path,
    chainId: state.chainAccount.scope.chainId,
    updatedAt: state.updatedAt,
    activeAddressType,
    confirmedRaw: confirmed.toString(),
    availableRaw: available.toString(),
    pendingRaw: pending.toString(),
    addresses: Object.freeze(addresses)
  })
}

export class BitcoinAddressBalancesCoordinator {
  private readonly reads = new Map<string, Promise<BitcoinAddressBalanceCatalog | null>>()

  constructor(
    private readonly storageRepository = new IndexedDbStorageV2Repository(),
    private readonly discoveryRepository = new IndexedDbBitcoinDiscoveryRepository(),
    private readonly inputReservations: Pick<
      BitcoinInputReservationRepository,
      'list'
    > = new IndexedDbBitcoinInputReservationRepository(),
    private readonly chainId = getBitcoinNetworkConfig(DEFAULT_NETWORK).chainId,
    private readonly preferences: Pick<
      BitcoinAccountPreferencesRepository,
      'get' | 'set'
    > = getBitcoinAccountPreferences(),
    private readonly scanAddressType: (
      addressType: BitcoinSupportedAddressType
    ) => Promise<BitcoinDiscoveryState | null> = scanBackgroundBitcoinAddressType,
    private readonly isNetworkEnabled: (
      source: KeyDomainSource,
      walletId: string,
      accountId: string
    ) => Promise<boolean> = (source, walletId, accountId) =>
      isStoredAccountNetworkEnabledForSource(
        source,
        walletId,
        accountId,
        DEFAULT_NETWORK,
        'bitcoin'
      )
  ) {}

  private accountNetworkEnabled(
    context: NonNullable<Awaited<ReturnType<typeof loadActiveBitcoinDiscoveryContext>>>
  ) {
    return this.isNetworkEnabled(
      context.keyDomainSource,
      context.chainAccount.scope.keyDomainId,
      context.chainAccount.scope.accountId
    )
  }

  readActive(): Promise<BitcoinAddressBalanceCatalog | null> {
    const { currentWalletId, currentAccountId } = useWalletStore.getState()
    const key = JSON.stringify([currentWalletId, currentAccountId])
    const pending = this.reads.get(key)
    if (pending) return pending
    const read = this.readActiveCatalog().finally(() => {
      if (this.reads.get(key) === read) this.reads.delete(key)
    })
    this.reads.set(key, read)
    return read
  }

  private async readActiveCatalog(): Promise<BitcoinAddressBalanceCatalog | null> {
    const context = await loadActiveBitcoinDiscoveryContext(this.storageRepository, this.chainId)
    if (!context || !(await this.accountNetworkEnabled(context))) return null
    const state = await this.discoveryRepository.get({
      chainAccount: context.chainAccount,
      accountIndex: context.accountIndex
    })
    if (!state) return null
    const activeAddressType = await this.preferences.get({
      network: DEFAULT_NETWORK,
      keyDomainId: context.chainAccount.scope.keyDomainId,
      accountId: context.chainAccount.scope.accountId
    })
    const reservations = await this.inputReservations.list({
      chainAccount: context.chainAccount,
      accountIndex: context.accountIndex,
      addressType: activeAddressType
    })
    const accountRoot = bitcoinDiscoveryAccountRoot(context)
    if (
      accountRoot !== undefined &&
      (isFixedSingleAddressBitcoinCheckpoint(state.checkpoint) ||
        !bitcoinDiscoveryAddressTypeComplete(state, 'p2wpkh'))
    )
      return null
    if (!(await this.accountNetworkEnabled(context))) return null
    return projectBitcoinAddressBalanceCatalog(
      state,
      reservedBitcoinOutpoints(reservations),
      activeAddressType,
      accountRoot
    )
  }

  async setActive(input: {
    readonly walletId: string
    readonly accountId: string
    readonly addressType: unknown
  }): Promise<BitcoinAddressBalanceCatalog | null> {
    const context = await loadActiveBitcoinDiscoveryContext(this.storageRepository, this.chainId)
    if (
      !context ||
      context.chainAccount.scope.keyDomainId !== input.walletId ||
      context.chainAccount.scope.accountId !== input.accountId
    ) {
      throw new Error('Bitcoin account preference does not match the active Account')
    }
    if (!(await this.accountNetworkEnabled(context))) {
      throw new Error('Bitcoin is not enabled for this Account')
    }
    const addressType = parseBitcoinAddressType(input.addressType)
    if (context.keyDomainSource.kind === 'hardware' && addressType !== 'p2wpkh') {
      throw new Error('Hardware Bitcoin accounts support only Native SegWit')
    }
    const state = await this.scanAddressType(addressType)
    if (
      !state ||
      state.chainAccount.id !== context.chainAccount.id ||
      !bitcoinDiscoveryAddressTypeComplete(state, addressType)
    ) {
      throw new Error('Bitcoin account discovery did not complete')
    }
    if (!(await this.accountNetworkEnabled(context))) {
      throw new Error('Bitcoin is not enabled for this Account')
    }
    await this.preferences.set(
      {
        network: DEFAULT_NETWORK,
        keyDomainId: context.chainAccount.scope.keyDomainId,
        accountId: context.chainAccount.scope.accountId
      },
      addressType
    )
    const catalog = await this.readActiveCatalog()
    this.reads.delete(JSON.stringify([input.walletId, input.accountId]))
    return catalog
  }
}

let coordinator: BitcoinAddressBalancesCoordinator | undefined

export function getBitcoinAddressBalancesCoordinator(): BitcoinAddressBalancesCoordinator {
  return (coordinator ??= new BitcoinAddressBalancesCoordinator())
}
