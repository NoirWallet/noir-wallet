import { test } from 'node:test'
import { expect } from '@playwright/test'
import { DEFAULT_CHAIN_ENDPOINT_SETTINGS } from '../../../../src/core/chains/chain-endpoint-settings.ts'
import { setActiveChainEndpointSettings } from '../../../../src/infrastructure/chains/active-chain-endpoint-settings.ts'
import { setActiveBlockExplorerPreferences } from '../../../../src/lib/block-explorer-preferences.ts'
import { getBitcoinChainId, getZcashChainId } from '../../../../src/core/chains/registry/index.ts'
import { getSwapTransactionReferences } from '../../../../src/services/swap/swap-status-model.ts'
import { formatExplorerUrl } from '../../../../src/lib/block-explorer-preferences.ts'

test.describe('chain explorer resolution', () => {
  test.afterEach(() => {
    setActiveChainEndpointSettings(DEFAULT_CHAIN_ENDPOINT_SETTINGS)
    setActiveBlockExplorerPreferences()
  })

  test('keeps mainnet Zcash swap and address identifiers in private explorer fragments', () => {
    const chainId = getZcashChainId('mainnet')
    const txid = 'ab'.repeat(32)
    const address = `t1${'A'.repeat(33)}`
    const [destination] = getSwapTransactionReferences({
      status: {
        destinationAsset: 'nep141:zec.omft.near',
        swapDetails: { destinationChainTxHashes: [{ hash: `0x${txid}` }] }
      },
      destinationChain: 'Zcash',
      network: 'mainnet'
    })
    expect(destination.url).toBe(`https://private.zecblock.com/#tx=${txid}`)
    expect(formatExplorerUrl(chainId, address, 'account', 'mainnet')).toBe(
      `https://private.zecblock.com/#address=${address}`
    )
    expect(formatExplorerUrl(chainId, 'u1shielded', 'account', 'mainnet')).toBe('')
  })

  test('preserves the legacy Zcash preference when no chain override exists', () => {
    setActiveBlockExplorerPreferences({ zcash: 'zcashexplorer' })
    expect(formatExplorerUrl(getZcashChainId('mainnet'), 'abc 123', 'transaction', 'mainnet')).toBe(
      'https://mainnet.zcashexplorer.app/transactions/abc%20123'
    )
  })

  test('resolves Swap transaction links without substituting an unrelated chain', () => {
    const rheaAsset = 'rhea:56/rhea:nep245%3Av2%5F1.omni.hot.tg%3A56%5F12zbnsg6xndDVj25QyL82YMPudb'
    for (const [originAsset, originChain, network, url] of [
      [rheaAsset, 'bsc', 'mainnet', 'https://bscscan.com/tx/0x123'],
      [rheaAsset, 'unknown-chain', 'mainnet', ''],
      [rheaAsset, 'bsc', 'testnet', ''],
      ['nep141:eth.omft.near', 'bsc', 'mainnet', 'https://etherscan.io/tx/0x123'],
      ['nep141:hype.base.near', 'base', 'mainnet', 'https://basescan.org/tx/0x123'],
      [
        'nep141:17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
        'near',
        'mainnet',
        'https://nearblocks.io/txns/0x123'
      ],
      ['eip155:777/slip44:60', 'bsc', 'mainnet', ''],
      [
        'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        'eip155',
        'mainnet',
        'https://etherscan.io/tx/0x123'
      ],
      ['eip155:11155111/slip44:60', 'eip155', 'testnet', 'https://sepolia.etherscan.io/tx/0x123']
    ]) {
      expect(
        getSwapTransactionReferences({
          status: { originAsset },
          originChain,
          originTxHash: '0x123',
          network
        }),
        `${originAsset} on ${originChain} (${network})`
      ).toEqual([{ role: 'origin', hash: '0x123', url }])
    }
  })

  test('uses chain-scoped explorer URL and transaction path overrides', () => {
    setActiveChainEndpointSettings({
      schemaVersion: 1,
      customEvmNetworks: [],
      overrides: [
        {
          chainId: getZcashChainId('mainnet'),
          explorer: {
            label: 'Private Zcash explorer',
            baseUrl: 'https://zcash-explorer.example',
            transactionPath: 'transactions'
          }
        },
        {
          chainId: getBitcoinChainId('mainnet'),
          explorer: {
            label: 'Private Bitcoin explorer',
            baseUrl: 'https://bitcoin-explorer.example',
            transactionPath: 'tx'
          }
        },
        {
          chainId: 'eip155:56',
          explorer: {
            label: 'Private BSC explorer',
            baseUrl: 'https://bsc-explorer.example',
            transactionPath: 'transaction'
          }
        },
        {
          chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
          explorer: {
            label: 'Private Solana explorer',
            baseUrl: 'https://solana-explorer.example',
            transactionPath: 'transaction'
          }
        },
        {
          chainId: 'near:mainnet',
          explorer: {
            label: 'Private NEAR explorer',
            baseUrl: 'https://near-explorer.example',
            transactionPath: 'transactions'
          }
        }
      ]
    })

    expect(
      formatExplorerUrl(getZcashChainId('mainnet'), 'zec-hash', 'transaction', 'mainnet')
    ).toBe('https://zcash-explorer.example/transactions/zec-hash')
    for (const originAsset of ['nep141:zec.omft.near', undefined]) {
      expect(
        getSwapTransactionReferences({
          status: { originAsset },
          originChain: 'Zcash',
          originTxHash: 'zec-hash',
          network: 'mainnet'
        })
      ).toEqual([
        {
          role: 'origin',
          hash: 'zec-hash',
          url: 'https://zcash-explorer.example/transactions/zec-hash'
        }
      ])
    }
    expect(
      formatExplorerUrl(getBitcoinChainId('mainnet'), 'btc-hash', 'transaction', 'mainnet')
    ).toBe('https://bitcoin-explorer.example/tx/btc-hash')
    expect(formatExplorerUrl('eip155:56', '0xhash', 'transaction', 'mainnet')).toBe(
      'https://bsc-explorer.example/transaction/0xhash'
    )
    expect(
      getSwapTransactionReferences({
        status: { originAsset: 'rhea:56' },
        originChain: 'bsc',
        originTxHash: '0xhash',
        network: 'mainnet'
      })
    ).toEqual([
      { role: 'origin', hash: '0xhash', url: 'https://bsc-explorer.example/transaction/0xhash' }
    ])
    expect(formatExplorerUrl('eip155:56', '0x1234/5678', 'account', 'mainnet')).toBe(
      'https://bsc-explorer.example/address/0x1234%2F5678'
    )
    expect(
      formatExplorerUrl(
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        'sol/hash',
        'transaction',
        'mainnet'
      )
    ).toBe('https://solana-explorer.example/transaction/sol%2Fhash')
    expect(
      formatExplorerUrl(
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        'sol/address',
        'account',
        'mainnet'
      )
    ).toBe('https://solana-explorer.example/address/sol%2Faddress')
    expect(formatExplorerUrl('near:mainnet', 'near hash', 'transaction', 'mainnet')).toBe(
      'https://near-explorer.example/transactions/near%20hash'
    )
    expect(formatExplorerUrl('near:mainnet', 'alice.near', 'account', 'mainnet')).toBe(
      'https://near-explorer.example/address/alice.near'
    )
    expect(
      formatExplorerUrl(
        'eip155:56',
        {
          kind: 'token',
          namespace: 'erc20',
          reference: '0x1234'
        },
        'asset',
        'mainnet'
      )
    ).toBe('https://bsc-explorer.example')
    expect(
      formatExplorerUrl(
        getBitcoinChainId('mainnet'),
        { kind: 'native', namespace: 'slip44', reference: '0' },
        'asset',
        'mainnet'
      )
    ).toBe('https://bitcoin-explorer.example')
    expect(formatExplorerUrl('eip155:31337', '0xlocal', 'transaction', 'mainnet')).toBe('')
    expect(formatExplorerUrl('eip155:31337', '0x1234', 'account', 'mainnet')).toBe('')
    expect(
      formatExplorerUrl(
        'eip155:31337',
        { kind: 'native', namespace: 'slip44', reference: '60' },
        'asset',
        'mainnet'
      )
    ).toBe('')
  })

  test('links bundled ERC-20 assets to their explorer token page', () => {
    expect(
      formatExplorerUrl(
        'eip155:56',
        {
          kind: 'token',
          namespace: 'erc20',
          reference: '0x1234'
        },
        'asset',
        'mainnet'
      )
    ).toBe('https://bscscan.com/token/0x1234')
  })

  test('builds Solana and NEAR Activity explorer links for both global modes', () => {
    const solanaHash = 'solana/hash'
    const nearHash = 'near hash'
    expect(
      formatExplorerUrl(
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        solanaHash,
        'transaction',
        'mainnet'
      )
    ).toBe('https://solscan.io/tx/solana%2Fhash')
    expect(
      formatExplorerUrl(
        'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
        solanaHash,
        'transaction',
        'testnet'
      )
    ).toBe('https://solscan.io/tx/solana%2Fhash?cluster=devnet')
    expect(formatExplorerUrl('near:mainnet', nearHash, 'transaction', 'mainnet')).toBe(
      'https://nearblocks.io/txns/near%20hash'
    )
    expect(formatExplorerUrl('near:testnet', nearHash, 'transaction', 'testnet')).toBe(
      'https://testnet.nearblocks.io/txns/near%20hash'
    )
  })
})
