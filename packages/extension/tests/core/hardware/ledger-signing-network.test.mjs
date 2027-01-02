import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BITCOIN_NETWORKS, NEAR_NETWORKS, SOLANA_NETWORKS } from '../../../src/config/networks.ts'
import { resolveLedgerSigningNetworkPresentation } from '../../../src/services/hardware/ledger-signing-network.ts'

const emptySettings = { schemaVersion: 1, customEvmNetworks: [], overrides: [] }

function present(chainId, networkMode, chainEndpointSettings = emptySettings) {
  return resolveLedgerSigningNetworkPresentation(chainId, { networkMode, chainEndpointSettings })
}

describe('ledger signing network presentation', () => {
  it('uses the EVM catalog display name and icon', () => {
    assert.deepEqual(present('eip155:42161', 'mainnet'), {
      networkName: 'Arbitrum',
      iconChain: 'arbitrum'
    })
    assert.deepEqual(present('eip155:1', 'mainnet'), {
      networkName: 'Ethereum',
      iconChain: 'eth'
    })
    assert.deepEqual(present('eip155:421614', 'testnet'), {
      networkName: 'Arbitrum Sepolia',
      iconChain: 'arbitrum'
    })
  })

  it('includes a custom EVM network from the active endpoint settings', () => {
    const settings = {
      schemaVersion: 1,
      customEvmNetworks: [
        {
          chainId: 'eip155:31337',
          numericChainId: 31337,
          displayName: 'Local EVM',
          nativeCurrency: { name: 'Local Ether', symbol: 'LETH', decimals: 18 },
          rpc: {
            protocol: 'evm-json-rpc',
            label: 'Local RPC',
            url: 'http://localhost:8545'
          }
        }
      ],
      overrides: []
    }
    assert.deepEqual(present('eip155:31337', 'mainnet', settings), {
      networkName: 'Local EVM',
      iconChain: 'eip155:31337'
    })
  })

  it('uses Bitcoin, Solana, and NEAR display names with their approval icons', () => {
    assert.deepEqual(present(BITCOIN_NETWORKS.mainnet.chainId, 'mainnet'), {
      networkName: 'Bitcoin',
      iconChain: 'btc'
    })
    assert.deepEqual(present(BITCOIN_NETWORKS.testnet.chainId, 'testnet'), {
      networkName: 'Bitcoin Testnet',
      iconChain: 'btc'
    })
    assert.deepEqual(present(SOLANA_NETWORKS.mainnet.chainId, 'mainnet'), {
      networkName: 'Solana',
      iconChain: 'solana'
    })
    assert.deepEqual(present(SOLANA_NETWORKS.devnet.chainId, 'testnet'), {
      networkName: 'Solana Devnet',
      iconChain: 'solana'
    })
    assert.deepEqual(present(NEAR_NETWORKS.mainnet.chainId, 'mainnet'), {
      networkName: 'NEAR',
      iconChain: 'near'
    })
    assert.deepEqual(present(NEAR_NETWORKS.testnet.chainId, 'testnet'), {
      networkName: 'NEAR Testnet',
      iconChain: 'near'
    })
  })

  it('keeps an unrecognized chain id and omits an icon', () => {
    assert.deepEqual(present('eip155:999999', 'mainnet'), { networkName: 'eip155:999999' })
    assert.deepEqual(present('eip155:42161', 'testnet'), { networkName: 'eip155:42161' })
    assert.deepEqual(present('solana:unknown', 'mainnet'), { networkName: 'solana:unknown' })
  })
})
