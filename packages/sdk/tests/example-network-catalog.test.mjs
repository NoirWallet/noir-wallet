import assert from 'node:assert/strict'
import test from 'node:test'

import { BUILTIN_EVM_NETWORKS } from '../../extension/src/config/networks.ts'
import { getEvmNetworkExamples } from '../example/src/evm-network-catalog.ts'

test('keeps the example network catalog aligned with the released wallet networks', () => {
  for (const mode of ['mainnet', 'testnet']) {
    assert.deepEqual(
      getEvmNetworkExamples(mode).map(network => network.request.chainId),
      BUILTIN_EVM_NETWORKS[mode].map(
        network => `0x${BigInt(network.chainId.slice('eip155:'.length)).toString(16)}`
      )
    )
  }
})
