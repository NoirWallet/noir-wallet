import type { EvmNetworkConfig } from '@/config/networks'
import { createConfiguredEvmRpcClient } from '@/infrastructure/chains/evm'
import { readAdapters } from '@/infrastructure/chains/readers'
import type { Network } from '@/types'
import { accountIdentityReaders } from '../account-addresses'

export function createBackgroundEvmBalanceReader(
  network: Network,
  networks: readonly EvmNetworkConfig[]
) {
  return readAdapters.evm.balance({
    networks,
    createRpc: config => createConfiguredEvmRpcClient(network, config, 'portfolio'),
    identityReaders: accountIdentityReaders
  })
}
