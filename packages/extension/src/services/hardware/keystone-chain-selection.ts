import type { ChainFeatureFlagValue } from '@/config/multichain-feature-flags'
import { deviceOperations } from '@/core/keyring/domain/hardware-capabilities'
import { productChainForPath } from '@/core/wallet/hardware-wallet-data'
import {
  KEYSTONE_PRODUCT_CHAINS_BY_PROFILE,
  type KeystoneChainSelection,
  type KeystoneMultiAccountsPayload
} from '@/lib/keystone'
import {
  deferredChainChoices,
  isSelectableChainFamily
} from '@/services/account/chain-selection-availability'
import { MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION } from '@/lib/zcash-hardware-compatibility'

export interface KeystoneNetworkBundle {
  readonly id: 'zcash' | 'multi-chain' | 'bitcoin-only'
  readonly name: string
  readonly firmwareDescription: string
  readonly requestedNetworks: readonly KeystoneChainSelection[]
  readonly comingSoonNetworks: readonly KeystoneChainSelection[]
  readonly disabled: boolean
}

export function buildKeystoneNetworkBundles(
  enabledFlags: readonly ChainFeatureFlagValue[]
): readonly KeystoneNetworkBundle[] {
  const deferred = deferredChainChoices(enabledFlags)
  const bundleNetworks = (networks: readonly KeystoneChainSelection[]) => {
    const supported = networks.filter(network => deviceOperations('keystone', network)?.transaction)
    const requestedNetworks = supported.filter(network =>
      isSelectableChainFamily(network, enabledFlags)
    )
    return {
      requestedNetworks,
      comingSoonNetworks: supported.filter(network =>
        deferred.some(choice => choice.family === network)
      ),
      disabled: requestedNetworks.length === 0
    }
  }
  const multiCoin = bundleNetworks(KEYSTONE_PRODUCT_CHAINS_BY_PROFILE['multi-coin'])
  const cypherpunk = bundleNetworks(KEYSTONE_PRODUCT_CHAINS_BY_PROFILE.cypherpunk)
  return Object.freeze([
    {
      id: 'multi-chain',
      name:
        multiCoin.requestedNetworks.length === 1 && multiCoin.requestedNetworks[0] === 'evm'
          ? 'EVM networks'
          : 'Multi-chain',
      firmwareDescription: 'Multi-Coin firmware',
      ...multiCoin
    },
    {
      id: 'zcash',
      name: cypherpunk.requestedNetworks.includes('bitcoin') ? 'Zcash + BTC' : 'Zcash',
      firmwareDescription: `Cypherpunk firmware ${MIN_KEYSTONE_ZCASH_FIRMWARE_VERSION}+`,
      ...cypherpunk
    },
    {
      id: 'bitcoin-only',
      name: 'Bitcoin only',
      firmwareDescription: 'Bitcoin-Only firmware',
      ...bundleNetworks(KEYSTONE_PRODUCT_CHAINS_BY_PROFILE['bitcoin-only'])
    }
  ])
}

export function filterKeystoneMultiAccountsPayload(
  payload: KeystoneMultiAccountsPayload,
  requestedNetworks: readonly KeystoneChainSelection[]
): KeystoneMultiAccountsPayload {
  const requested = new Set(requestedNetworks)
  return Object.freeze({
    ...payload,
    keys: Object.freeze(
      payload.keys.filter(key => {
        const chain = productChainForPath(key.derivationPath)
        return chain !== null && requested.has(chain)
      })
    )
  })
}
