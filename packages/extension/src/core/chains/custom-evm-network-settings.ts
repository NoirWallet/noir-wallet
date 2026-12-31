import {
  parseChainEndpointSettings,
  parseCustomEvmNetwork,
  withCustomEvmNetwork,
  withoutCustomEvmNetwork,
  type ChainEndpointSettings
} from './chain-endpoint-settings'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import { parseChainId } from './registry'
import { NetworkSettingsError } from './network-settings-error'

export function assertChainEndpointSettingsUnchanged(
  current: ChainEndpointSettings,
  expected: unknown
): void {
  if (JSON.stringify(current) !== JSON.stringify(parseChainEndpointSettings(expected))) {
    throw new NetworkSettingsError('networks.settingsChanged', 'Network settings changed')
  }
}

export async function assertCustomEvmNetworksHaveNoPendingTransactions(
  chainIds: readonly string[],
  scopes: readonly TransactionAccountScope[],
  transactions: Pick<TransactionRepository, 'list'>
): Promise<void> {
  for (const chainId of chainIds.map(value => parseChainId(value).id)) {
    for (const scope of scopes) {
      const pending = await transactions.list({
        scope,
        chainId,
        statuses: ['signed', 'broadcast', 'confirming'],
        limit: 1
      })
      if (pending.length > 0) {
        throw new NetworkSettingsError(
          'networks.pendingTransactions',
          'Network has pending transactions'
        )
      }
    }
  }
}

/** Compare the reviewed definition while merging into the latest settings. */
export function saveCustomEvmNetworkSettings(
  settings: ChainEndpointSettings,
  value: unknown,
  expectedValue?: unknown
): ChainEndpointSettings {
  const network = parseCustomEvmNetwork(value)
  const expected = expectedValue === undefined ? undefined : parseCustomEvmNetwork(expectedValue)
  const current = settings.customEvmNetworks.find(item => item.chainId === network.chainId)
  if (expected === undefined) {
    if (current) throw new NetworkSettingsError('networks.alreadyAdded', 'Network already exists')
  } else if (
    expected.chainId !== network.chainId ||
    JSON.stringify(current) !== JSON.stringify(expected)
  ) {
    throw new NetworkSettingsError('networks.settingsChanged', 'Network settings changed')
  }
  return withCustomEvmNetwork(settings, network)
}

export function removeCustomEvmNetworkSettings(
  settings: ChainEndpointSettings,
  value: unknown
): ChainEndpointSettings {
  const expected = parseCustomEvmNetwork(value)
  const current = settings.customEvmNetworks.find(item => item.chainId === expected.chainId)
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new NetworkSettingsError('networks.settingsChanged', 'Network settings changed')
  }
  return withoutCustomEvmNetwork(settings, expected.chainId)
}
