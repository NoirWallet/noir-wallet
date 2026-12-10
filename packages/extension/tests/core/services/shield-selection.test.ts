import './install-build-defines.ts'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { ZCASH_CHAIN_FEATURE_FLAG } from '../../../src/config/multichain-feature-flags.ts'
import { getZcashChainId } from '../../../src/core/chains/registry/index.ts'
import { isShieldProviderId } from '../../../src/services/shield/index.ts'
import {
  availableShieldProviders,
  getAssetShieldProvider,
  navigationShieldProviders
} from '../../../src/services/shield/popup/selection.ts'
import { zcashShield } from '../../../src/services/shield/providers/zcash-shield/config.ts'
import type { ShieldContext } from '../../../src/services/shield/types/index.ts'

function chain(id: string, family: string, actions: readonly string[]) {
  return {
    id,
    family,
    network: { kind: 'mainnet' as const },
    capabilities: {
      signing: { status: 'available' as const },
      address: { status: 'available' as const },
      transaction: { status: 'available' as const, actions }
    }
  }
}

function context(input: {
  readonly network?: 'mainnet' | 'testnet'
  readonly keySource?: ShieldContext['keySource']
  readonly enabledFlags?: ShieldContext['enabledFlags']
  readonly chains: ReturnType<typeof chain>[]
  readonly walletSource?: ShieldContext['account'] extends infer T
    ? T extends { walletSource: infer S }
      ? S
      : never
    : never
}): ShieldContext {
  return {
    network: input.network ?? 'mainnet',
    keySource: input.keySource,
    enabledFlags: input.enabledFlags ?? [ZCASH_CHAIN_FEATURE_FLAG],
    account: {
      walletId: 'wallet',
      walletDisplayName: 'Wallet',
      walletSource: input.walletSource ?? { kind: 'software' },
      accountId: 'account',
      accountDisplayName: 'Account',
      accountIndex: 0,
      active: true,
      networks: input.chains.map(item => ({ chain: item, addresses: [] }))
    } as ShieldContext['account']
  }
}

test('software Zcash shield actions follow the account chain and feature flag', () => {
  const zcash = chain(getZcashChainId('mainnet'), 'zcash', ['native-transfer', 'shield'])
  const software = context({ chains: [zcash] })
  expect(availableShieldProviders('shield', software)).toEqual(['zcash-shield'])
  expect(availableShieldProviders('send', software)).toEqual(['zcash-shield'])
  expect(availableShieldProviders('receive', software)).toEqual(['zcash-shield'])
  expect(navigationShieldProviders('swap', software)).toEqual([])
  expect(
    availableShieldProviders('receive', context({ chains: [zcash], enabledFlags: [] }))
  ).toEqual([])
  expect(availableShieldProviders('receive', { ...software, account: null })).toEqual([])
})

test('Keystone can send shielded ZEC and cannot shield transparent funds', () => {
  const zcash = chain(getZcashChainId('mainnet'), 'zcash', ['native-transfer', 'shield'])
  expect(
    availableShieldProviders('shield', context({ chains: [zcash], keySource: 'keystone' }))
  ).toEqual([])
  expect(
    availableShieldProviders('send', context({ chains: [zcash], keySource: 'keystone' }))
  ).toEqual(['zcash-shield'])
})

test('testnet keeps native Zcash shield and drops NEAR confidential', () => {
  const zcash = chain(getZcashChainId('testnet'), 'zcash', ['native-transfer', 'shield'])
  const ctx = context({ network: 'testnet', chains: [zcash] })
  expect(availableShieldProviders('receive', ctx)).toEqual(['zcash-shield'])
  expect(availableShieldProviders('send', ctx)).toEqual(['zcash-shield'])
})

test('assets belong to the provider that owns their chain family', () => {
  expect(getAssetShieldProvider({ asset: { chainId: getZcashChainId('mainnet') } } as never)).toBe(
    'zcash-shield'
  )
  expect(getAssetShieldProvider({ asset: { chainId: 'eip155:1' } } as never)).toBe(
    'near-confidential'
  )
  expect(isShieldProviderId('zcash-shield')).toBe(true)
  expect(isShieldProviderId('public')).toBe(false)
  expect(zcashShield.id).toBe('zcash-shield')
})
