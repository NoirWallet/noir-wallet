import type { Network } from '@/types'
import { isChainFamilyEnabled } from '@/config/multichain-feature-flags'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { networkSwitchBitcoinDerivation } from '../bootstrap/context'
import { nearBetaEnabled } from '../bootstrap/feature-flags'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import {
  isAccountChainEnabled,
  isAccountNetworkEnabled
} from '@/core/wallet/account-network-selection'
import {
  hasSoftwareNetworkAccountPolicy,
  softwareNetworkAccounts
} from '@/core/wallet/software-network-accounts'
import { rehydrateWalletStore, useWalletStore, flushWalletStore } from '@/store/wallet-store'
import { getNearNetworkConfig } from '@/config/networks'
import { createExtensionNearIdentityPinStore } from '../chains/near/near-identity-pin'
import {
  deriveSoftwareEd25519NetworkMetadata,
  softwareNearAccountPresence
} from './software-ed25519-metadata'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import { getBitcoinChainId, getZcashChainId, parseChainId } from '@/core/chains/registry'

const enabledAccountFamilies = Object.keys(softwareNetworkAccounts)
  .filter(hasSoftwareNetworkAccountPolicy)
  .filter(family => isChainFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__))

export async function prepareSoftwareWalletNetworkMetadata(
  target: Network
): Promise<string | undefined> {
  await rehydrateWalletStore()
  const wallets = useWalletStore
    .getState()
    .wallets.filter(wallet => !isZcashHardwareKeySource(wallet.keySource))
  const nearChainId = getNearNetworkConfig(target).chainId
  const switching =
    target !== DEFAULT_NETWORK || target !== useWalletStore.getState().currentNetwork
  if (!wallets.length) {
    if (switching) {
      useWalletStore.getState().setCurrentNetwork(target)
      await flushWalletStore()
    }
    return
  }
  const inventory = await credentialLifecycle.readNetworkMetadataInventory(target)
  const nearIdentityPins =
    nearBetaEnabled && target === 'mainnet' ? createExtensionNearIdentityPinStore() : null
  const metadata: NetworkAccountMetadataInput[] = []
  let boundWalletId: string | undefined
  let projectionChanged = switching

  for (const wallet of wallets) {
    const pending = []
    for (const account of wallet.accounts) {
      const { nearChainIds, complete } = inventory(wallet.id, account)
      const families = enabledAccountFamilies.filter(family => {
        const policy = softwareNetworkAccounts[family]
        return (
          policy.selection === 'all' ||
          isAccountChainEnabled(account, target, family, policy.chainId(target))
        )
      })
      const nearEnabled = nearBetaEnabled && isAccountNetworkEnabled(account, target, 'near')
      const nearIdentityPin =
        nearEnabled && nearIdentityPins
          ? await nearIdentityPins.read({
              network: 'mainnet',
              walletId: wallet.id,
              accountId: account.id
            })
          : null
      if (!switching && complete(families, nearEnabled, nearIdentityPin)) continue
      const nearPresence = softwareNearAccountPresence(nearChainIds, nearChainId)
      pending.push({ account, families, nearPresence, nearIdentityPin, nearEnabled })
    }
    if (!pending.length) continue
    if (!(await credentialSession.bindZcashCredential(wallet.id))) {
      throw new Error('The Wallet credential session expired. Unlock and try again.')
    }
    boundWalletId = wallet.id
    const zcashAddresses = await backgroundZcashWalletRuntime.deriveSoftwareWalletAddresses(
      wallet.id,
      target,
      new Set(pending.map(item => item.account.id))
    )
    for (const { account, families, nearPresence, nearIdentityPin, nearEnabled } of pending) {
      const zcash = zcashAddresses[account.id]
      if (!zcash) throw new Error('Unable to derive the target Zcash Account')
      const bitcoin = await networkSwitchBitcoinDerivation.deriveAddress(
        parseKeyDomainId(wallet.id),
        {
          chainId: parseChainId(getBitcoinChainId(target)).id,
          addressType: 'p2wpkh',
          accountIndex: account.derivationIndex,
          change: false,
          addressIndex: 0
        }
      )
      const accounts = await deriveSoftwareEd25519NetworkMetadata({
        keyDomainId: wallet.id,
        accountIndex: account.derivationIndex,
        network: target,
        publicFamilies: families,
        nearEnabled: nearEnabled && (nearPresence !== 'current' || nearIdentityPin !== null),
        nearAccountPresence: nearPresence,
        nearIdentityPin
      })
      metadata.push({
        keyDomainId: parseKeyDomainId(wallet.id),
        accountId: parseAccountId(account.id),
        accountIndex: account.derivationIndex,
        zcashNetwork: target,
        zcashChainId: getZcashChainId(target),
        zcashAddresses: zcash,
        bitcoin,
        ...accounts
      })
    }
  }
  if (metadata.length > 0) {
    const result = await credentialLifecycle.synchronizeNetworkAccountMetadata(metadata)
    if (result.status === 'storage-v2-inactive') throw new Error('Storage V2 is not active')
    for (const { keyDomainId, accountId, accountIndex, zcashAddresses: zcash } of metadata) {
      const account = useWalletStore.getState().getAccount(keyDomainId, accountId)
      if (!account || account.derivationIndex !== accountIndex)
        throw new Error('Wallet account changed during metadata synchronization')
      const existing = account.networkAddresses?.[target]
      if (
        existing &&
        existing.fullUnified === zcash.fullUnified &&
        existing.shielded === zcash.shielded &&
        existing.transparent === zcash.transparent &&
        existing.transparentAddressIndex === zcash.transparentAddressIndex &&
        existing.bonsai === zcash.bonsai &&
        account.networkBirthdayHeights?.[target] !== undefined
      )
        continue
      projectionChanged = true
      useWalletStore.getState().updateAccountInWallets(keyDomainId, accountId, {
        networkAddresses: {
          ...account.networkAddresses,
          [target]: zcash
        },
        networkBirthdayHeights: {
          ...account.networkBirthdayHeights,
          [target]: account.networkBirthdayHeights?.[target] ?? 0
        }
      })
    }
  }
  if (projectionChanged) {
    useWalletStore.getState().setCurrentNetwork(target)
    await flushWalletStore()
  }
  return boundWalletId
}

export async function synchronizeCurrentSoftwareWalletNetworkMetadata(): Promise<void> {
  if (nearBetaEnabled) {
    await credentialLifecycle.reconcileImportedNearAccounts(DEFAULT_NETWORK)
  }
  if (enabledAccountFamilies.length === 0 && !nearBetaEnabled) return
  const boundWalletId = await prepareSoftwareWalletNetworkMetadata(DEFAULT_NETWORK)
  const currentWalletId = useWalletStore.getState().currentWalletId
  if (!boundWalletId || boundWalletId === currentWalletId) return
  const currentWallet = currentWalletId
    ? useWalletStore.getState().getWallet(currentWalletId)
    : null
  if (
    currentWalletId &&
    !isZcashHardwareKeySource(currentWallet?.keySource) &&
    !(await credentialSession.bindZcashCredential(currentWalletId))
  ) {
    throw new Error('Unable to restore the active Zcash credential binding')
  }
}
