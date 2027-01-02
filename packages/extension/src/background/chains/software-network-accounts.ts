import { isChainFamilyEnabled } from '@/config/multichain-feature-flags'
import { getNearNetworkConfig } from '@/config/networks'
import { parseAccountId } from '@/core/accounts/domain'
import { getZcashChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  isAccountChainEnabled,
  isAccountNetworkEnabled
} from '@/core/wallet/account-network-selection'
import {
  hasSoftwareNetworkAccountPolicy,
  softwareNetworkAccounts
} from '@/core/wallet/software-network-accounts'
import type { NetworkAccountMetadataInput } from '@/infrastructure/keyring/network-account-metadata-coordinator'
import type { AccountAddresses, AccountData, Network } from '@/types'
import { nearBetaEnabled } from '../bootstrap/feature-flags'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import {
  deriveSoftwareEd25519NetworkMetadata,
  softwareNearAccountPresence,
  type DeriveSoftwareEd25519MetadataInput
} from '../wallet/software-ed25519-metadata'
import { deriveBitcoinNetworkAddress } from './bitcoin/bitcoin-receive-addresses'
import { createExtensionNearIdentityPinStore } from './near/near-identity-pin'

const enabledAccountFamilies = Object.keys(softwareNetworkAccounts)
  .filter(hasSoftwareNetworkAccountPolicy)
  .filter(family => isChainFamilyEnabled(family, __ENABLED_CHAIN_FEATURE_FLAGS__))

export async function prepareCurrentAccountSync(network: Network): Promise<boolean> {
  if (nearBetaEnabled) await credentialLifecycle.reconcileImportedNearAccounts(network)
  return nearBetaEnabled || enabledAccountFamilies.length > 0
}

export async function createSoftwareAccountPlanner(network: Network, switching: boolean) {
  const inventory = await credentialLifecycle.readNetworkMetadataInventory(network)
  const nearChainId = getNearNetworkConfig(network).chainId
  const pins =
    nearBetaEnabled && network === 'mainnet' ? createExtensionNearIdentityPinStore() : null

  return async (walletId: string, account: AccountData) => {
    const { nearChainIds, complete } = inventory(walletId, account)
    const publicFamilies = enabledAccountFamilies.filter(family => {
      const policy = softwareNetworkAccounts[family]
      return (
        policy.selection === 'all' ||
        isAccountChainEnabled(account, network, family, policy.chainId(network))
      )
    })
    const nearEnabled = nearBetaEnabled && isAccountNetworkEnabled(account, network, 'near')
    const nearIdentityPin =
      nearEnabled && pins
        ? await pins.read({ network: 'mainnet', walletId, accountId: account.id })
        : null
    if (!switching && complete(publicFamilies, nearEnabled, nearIdentityPin)) return null
    const nearAccountPresence = softwareNearAccountPresence(nearChainIds, nearChainId)
    return {
      account,
      publicFamilies,
      nearEnabled: nearEnabled && (nearAccountPresence !== 'current' || nearIdentityPin !== null),
      nearAccountPresence,
      nearIdentityPin
    }
  }
}

type SoftwareAccountPlan = Omit<
  DeriveSoftwareEd25519MetadataInput,
  'keyDomainId' | 'accountIndex' | 'network'
> & { readonly account: AccountData }

export async function deriveSoftwareAccountMetadata(
  walletId: string,
  network: Network,
  { account, ...options }: SoftwareAccountPlan,
  zcashAddresses: AccountAddresses | undefined
): Promise<NetworkAccountMetadataInput> {
  if (!zcashAddresses) throw new Error('Unable to derive the target Zcash Account')
  const keyDomainId = parseKeyDomainId(walletId)
  const accountIndex = account.derivationIndex
  const bitcoin = await deriveBitcoinNetworkAddress(keyDomainId, network, accountIndex)
  const accounts = await deriveSoftwareEd25519NetworkMetadata({
    ...options,
    keyDomainId,
    accountIndex,
    network
  })
  return {
    keyDomainId,
    accountId: parseAccountId(account.id),
    accountIndex,
    zcashNetwork: network,
    zcashChainId: getZcashChainId(network),
    zcashAddresses,
    bitcoin,
    ...accounts
  }
}
