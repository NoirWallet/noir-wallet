import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { expect } from '@playwright/test'

import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import {
  canShieldSolanaFromPublic,
  listSolanaShieldDepositAssets,
  SOLANA_SHIELD_DEPOSIT_SOL_RESERVE_LAMPORTS,
  solanaShieldDepositMaximumRaw,
  solanaShieldRefundAddress
} from '../../../src/services/confidential/solana-shield-deposit.ts'

const solanaChainId = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const solProtocolId = 'nep141:sol.omft.near'
const usdcProtocolId = 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near'
const solAssetId = `${solanaChainId}/slip44:501`
const usdcAssetId = `${solanaChainId}/token:${usdcMint}`
const solanaKey = label => encodeSolanaBase58(createHash('sha256').update(label).digest())
const own = solanaKey('own')

const solanaChain = {
  id: solanaChainId,
  family: 'solana',
  displayName: 'Solana',
  network: { kind: 'mainnet' },
  capabilities: { transaction: { status: 'available' } }
}
const evmChain = {
  id: 'eip155:8453',
  family: 'evm',
  displayName: 'Base',
  network: { kind: 'mainnet' },
  capabilities: { transaction: { status: 'available' } }
}

function publicAsset(id, decimals, totalRaw, availableRaw = totalRaw) {
  return {
    asset: { id, chainId: solanaChainId, kind: id === solAssetId ? 'native' : 'token' },
    metadata: { symbol: id === solAssetId ? 'SOL' : 'USDC', decimals },
    balance: { totalRaw, availableRaw }
  }
}

const tokens = [
  { assetId: 'nep141:eth.omft.near', blockchain: 'eth', symbol: 'ETH', decimals: 18 },
  { assetId: solProtocolId, blockchain: 'sol', symbol: 'SOL', decimals: 9 },
  {
    assetId: usdcProtocolId,
    blockchain: 'sol',
    symbol: 'USDC',
    decimals: 6,
    contractAddress: usdcMint
  },
  {
    assetId: 'nep141:sol-0000000000000000000000000000000000000000.omft.near',
    blockchain: 'sol',
    symbol: 'BONK',
    decimals: 5,
    contractAddress: solanaKey('bonk')
  }
]

function model(assets) {
  return {
    scope: { keyDomainId: 'wallet', accountId: 'account' },
    status: 'ready',
    chains: [{ chain: solanaChain, status: 'ready', assets, errorCodes: [] }],
    assets,
    ignoredAssetCount: 0
  }
}

function account(overrides = {}) {
  return {
    walletId: 'wallet',
    accountId: 'account',
    walletSource: { kind: 'software' },
    networks: [
      {
        chain: evmChain,
        addresses: [
          { preferredForReceive: true, value: '0x1111111111111111111111111111111111111111' }
        ]
      },
      { chain: solanaChain, addresses: [{ preferredForReceive: true, value: own }] }
    ],
    ...overrides
  }
}

test('Shield from Public lists only SOL and Solana USDC held on the Solana address', () => {
  const sol = publicAsset(solAssetId, 9, '100000000')
  const usdc = publicAsset(usdcAssetId, 6, '5000000')
  const rows = listSolanaShieldDepositAssets(model([sol, usdc]), tokens, 'mainnet')
  expect(rows.map(row => [row.asset.asset.id, row.token.assetId, row.native])).toEqual([
    [solAssetId, solProtocolId, true],
    [usdcAssetId, usdcProtocolId, false]
  ])
  // A wallet asset whose decimals disagree with the 1Click token is not offered.
  expect(
    listSolanaShieldDepositAssets(model([publicAsset(usdcAssetId, 9, '5')]), tokens, 'mainnet')
  ).toEqual([])
  const unavailable = model([sol])
  unavailable.chains[0].chain = {
    ...solanaChain,
    capabilities: { transaction: { status: 'unavailable' } }
  }
  expect(listSolanaShieldDepositAssets(unavailable, tokens, 'mainnet')).toEqual([])
  expect(listSolanaShieldDepositAssets(null, tokens, 'mainnet')).toEqual([])
})

test('Shield from Public keeps a SOL reserve and spends no more than is available', () => {
  const [sol, usdc] = listSolanaShieldDepositAssets(
    model([
      publicAsset(solAssetId, 9, '100000000', '90000000'),
      publicAsset(usdcAssetId, 6, '5000000')
    ]),
    tokens,
    'mainnet'
  )
  expect(solanaShieldDepositMaximumRaw(sol)).toBe(
    90_000_000n - SOLANA_SHIELD_DEPOSIT_SOL_RESERVE_LAMPORTS
  )
  expect(solanaShieldDepositMaximumRaw(usdc)).toBe(5_000_000n)
  const [dust] = listSolanaShieldDepositAssets(
    model([publicAsset(solAssetId, 9, '5000000')]),
    tokens,
    'mainnet'
  )
  expect(solanaShieldDepositMaximumRaw(dust)).toBe(0n)
})

test('Shield from Public needs a mainnet software account with Solana and EVM Shield', () => {
  const flags = ['chain.evm', 'chain.solana']
  expect(canShieldSolanaFromPublic(account(), 'mainnet', flags)).toBe(true)
  expect(canShieldSolanaFromPublic(account(), 'testnet', flags)).toBe(false)
  expect(canShieldSolanaFromPublic(account(), 'mainnet', ['chain.evm'])).toBe(false)
  expect(
    canShieldSolanaFromPublic(
      account({ walletSource: { kind: 'private-key', chainFamily: 'solana' } }),
      'mainnet',
      flags
    )
  ).toBe(false)
  // Shield signs with the EVM identity, so an account without one cannot shield SOL.
  expect(
    canShieldSolanaFromPublic(account({ networks: account().networks.slice(1) }), 'mainnet', flags)
  ).toBe(false)
  expect(canShieldSolanaFromPublic(null, 'mainnet', flags)).toBe(false)
})

test('Shield from Public refunds only to the account Solana receive address', () => {
  expect(solanaShieldRefundAddress(account(), solanaChainId)).toBe(own)
  expect(solanaShieldRefundAddress(account(), 'eip155:8453')).toBe(null)
  expect(
    solanaShieldRefundAddress(
      account({
        networks: [
          { chain: solanaChain, addresses: [{ preferredForReceive: true, value: 'not-a-key' }] }
        ]
      }),
      solanaChainId
    )
  ).toBe(null)
  expect(solanaShieldRefundAddress(null, solanaChainId)).toBe(null)
})
