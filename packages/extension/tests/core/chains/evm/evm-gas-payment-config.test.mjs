import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { resolveGasApiOrigin } from '../../../../scripts/lib/extension-build-config.ts'
import {
  EVM_GAS_PAYMENT_CHAINS,
  EVM_GAS_PAYMENT_PROTOCOL,
  isEvmGasPaymentChainEnabled,
  listEvmGasPaymentAssetIds,
  listEvmGasPaymentTokens
} from '../../../../src/config/evm-gas-payment.ts'
import { isEvmGasPaymentSurfaceEnabled } from '../../../../src/popup/services/evm-gas-payment.ts'
import {
  EVM_GAS_POLICY_CHAINS,
  EVM_GAS_POLICY_PROTOCOL
} from '../../../../../evm-gas-worker/src/policy.ts'

const buildFiles = [
  new URL('../../../../scripts/lib/extension-build-config.ts', import.meta.url),
  new URL('../../../../vite.config.ts', import.meta.url),
  new URL('../../../../src/vite-env.d.ts', import.meta.url),
  new URL('../../../../../../.env.example', import.meta.url),
  new URL('../../../../../../.github/workflows/extension-ci.yml', import.meta.url),
  new URL('../../../../../../.github/workflows/extension-release.yml', import.meta.url),
  new URL('../../../../../../.github/workflows/extension-preview-config.yml', import.meta.url)
]

function tokenIdentity(chains) {
  return chains.map(chain => ({
    chainId: chain.chainId,
    tokens: chain.tokens.map(token => ({
      address: token.address,
      symbol: token.symbol,
      decimals: token.decimals,
      approveResetRequired: token.approveResetRequired
    }))
  }))
}

describe('EVM gas payment configuration', () => {
  it('keeps the Pimlico key out of the extension build inputs', () => {
    const vite = readFileSync(new URL('../../../../vite.config.ts', import.meta.url), 'utf8')
    const buildConfig = readFileSync(
      new URL('../../../../scripts/lib/extension-build-config.ts', import.meta.url),
      'utf8'
    )
    assert.match(vite, /__EVM_GAS_API_ORIGIN__/)
    assert.match(buildConfig, /export function resolveGasApiOrigin/)
    for (const file of buildFiles) {
      assert.equal(readFileSync(file, 'utf8').includes('PIMLICO_API_KEY'), false, file.pathname)
    }
  })

  it('matches the worker token whitelist and protocol constants', () => {
    assert.deepEqual(EVM_GAS_PAYMENT_PROTOCOL, EVM_GAS_POLICY_PROTOCOL)
    assert.deepEqual(
      tokenIdentity(EVM_GAS_PAYMENT_CHAINS.mainnet),
      tokenIdentity(EVM_GAS_POLICY_CHAINS.mainnet)
    )
    assert.deepEqual(
      tokenIdentity(EVM_GAS_PAYMENT_CHAINS.testnet),
      tokenIdentity(EVM_GAS_POLICY_CHAINS.testnet)
    )
    assert.deepEqual(
      EVM_GAS_PAYMENT_CHAINS.mainnet.map(chain => chain.tokens.map(token => token.address)),
      EVM_GAS_POLICY_CHAINS.mainnet.map(chain => chain.tokens.map(token => token.address))
    )
    assert.deepEqual(
      EVM_GAS_PAYMENT_CHAINS.testnet.map(chain => chain.tokens.map(token => token.address)),
      EVM_GAS_POLICY_CHAINS.testnet.map(chain => chain.tokens.map(token => token.address))
    )
  })

  it('enables sponsored mainnet chains and keeps USDC ahead of USDT', () => {
    assert.equal(isEvmGasPaymentChainEnabled('testnet', 'eip155:84532'), true)
    assert.equal(isEvmGasPaymentChainEnabled('mainnet', 'eip155:84532'), false)
    assert.equal(isEvmGasPaymentChainEnabled('mainnet', 'eip155:1'), true)
    assert.equal(isEvmGasPaymentChainEnabled('mainnet', 'eip155:8453'), true)
    assert.equal(isEvmGasPaymentChainEnabled('mainnet', 'eip155:42161'), true)
    assert.equal(isEvmGasPaymentChainEnabled('mainnet', 'eip155:137'), true)
    assert.equal(isEvmGasPaymentChainEnabled('mainnet', 'eip155:56'), true)
    assert.equal(isEvmGasPaymentChainEnabled('testnet', 'eip155:11155111'), false)
    assert.equal(isEvmGasPaymentChainEnabled('testnet', 'eip155:97'), false)
    assert.deepEqual(listEvmGasPaymentTokens('testnet', 'eip155:97'), [])
    for (const chain of EVM_GAS_PAYMENT_CHAINS.mainnet) {
      assert.equal(chain.enabled, true)
      if (chain.chainId === 'eip155:56') continue
      assert.deepEqual(
        chain.tokens.map(token => token.symbol),
        ['USDC', 'USDT']
      )
      assert.deepEqual(
        chain.tokens.map(token => token.priority),
        [0, 1]
      )
    }
    const ethereumUsdt = listEvmGasPaymentTokens('mainnet', 'eip155:1').find(
      token => token.symbol === 'USDT'
    )
    assert.equal(ethereumUsdt.approveResetRequired, true)
    assert.equal(ethereumUsdt.address, '0xdAC17F958D2ee523a2206206994597C13D831ec7')
    const bnb = listEvmGasPaymentTokens('mainnet', 'eip155:56')
    assert.deepEqual(
      bnb.map(token => ({ symbol: token.symbol, decimals: token.decimals, priority: token.priority })),
      [{ symbol: 'USDT', decimals: 18, priority: 0 }]
    )
    assert.equal(bnb.some(token => token.symbol === 'USDC'), false)
    const baseUsdt = listEvmGasPaymentTokens('mainnet', 'eip155:8453').find(
      token => token.symbol === 'USDT'
    )
    assert.equal(baseUsdt.address, '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2')
    assert.equal(
      listEvmGasPaymentTokens('testnet', 'eip155:84532')[0].address,
      '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
    )
  })

  it('lists lowercase portfolio asset ids for every whitelist token', () => {
    const mainnet = listEvmGasPaymentAssetIds('mainnet')
    assert.deepEqual(mainnet, [
      'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7',
      'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
      'eip155:8453/erc20:0xfde4c96c8593536e31f229ea8f37b2ada2699bb2',
      'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831',
      'eip155:42161/erc20:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
      'eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
      'eip155:137/erc20:0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
      'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'
    ])
    const testnetAddresses = EVM_GAS_PAYMENT_CHAINS.testnet.flatMap(chain =>
      chain.tokens.map(token => token.address.toLowerCase())
    )
    for (const address of testnetAddresses) {
      assert.equal(
        mainnet.some(assetId => assetId.endsWith(address)),
        false,
        address
      )
    }
  })

  it('turns sponsorship on only when a gas API origin is configured', () => {
    const flags = readFileSync(
      new URL('../../../../src/config/multichain-feature-flags.ts', import.meta.url),
      'utf8'
    )
    assert.equal(flags.includes('chain.evm.gas-payment'), false)
    const surface = {
      chainEnabled: true,
      accountKind: 'software',
      sourceMode: 'main',
      sendPrivately: false,
      assetBlocked: false
    }
    assert.equal(isEvmGasPaymentSurfaceEnabled({ ...surface, originConfigured: true }), true)
    assert.equal(isEvmGasPaymentSurfaceEnabled({ ...surface, originConfigured: false }), false)
  })

  it('accepts the development loopback origin and rejects it for production', () => {
    assert.equal(resolveGasApiOrigin(undefined, 'production'), '')
    assert.equal(resolveGasApiOrigin('  ', 'development'), '')
    assert.equal(
      resolveGasApiOrigin('http://127.0.0.1:8787', 'development'),
      'http://127.0.0.1:8787'
    )
    assert.equal(resolveGasApiOrigin(' https://gas.example/ ', 'production'), 'https://gas.example')
    assert.throws(() => resolveGasApiOrigin('http://127.0.0.1:8787', 'production'))
    assert.throws(() => resolveGasApiOrigin('http://127.0.0.1:8787', 'beta'))
    assert.throws(() => resolveGasApiOrigin('https://gas.example?apikey=secret', 'development'))
    assert.throws(() => resolveGasApiOrigin('http://gas.example', 'development'))
  })
})
