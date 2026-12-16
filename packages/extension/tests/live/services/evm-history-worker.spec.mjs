import { expect, test } from '@playwright/test'

import { getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import { resolveHistoryApiOrigin } from '../../../scripts/lib/extension-build-config.ts'

const PROBE_ADDRESS = '0x000000000000000000000000000000000000dEaD'
const HISTORY_KINDS = ['transactions', 'transfers']

function historyOrigin() {
  return resolveHistoryApiOrigin(process.env.EVM_HISTORY_API_ORIGIN, 'production')
}

async function probeHistory(origin, kind, networks) {
  const chainIds = networks.map(network => network.chainId)
  const response = await fetch(new URL('/v1/history', origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, chainIds, address: PROBE_ADDRESS }),
    signal: AbortSignal.timeout(20_000)
  })
  expect(response.status, `${kind} ${chainIds.join(',')} history probe`).toBe(200)
  const envelope = await response.json()
  expect(envelope).toMatchObject({ version: 1, items: expect.any(Array) })
  expect(envelope.failedChainIds ?? []).toEqual([])
  expect(envelope.items.length).toBeLessThanOrEqual(kind === 'transactions' ? 200 : 2000)
  for (const item of envelope.items) {
    expect(chainIds).toContain(item.chainId)
  }
}

test.describe('live EVM history Worker', () => {
  test.skip(
    process.env.LIVE_EVM_HISTORY_PROXY !== '1',
    'Set LIVE_EVM_HISTORY_PROXY=1 after the production Worker is deployed'
  )
  test.setTimeout(180_000)

  let supported
  test.beforeAll(async () => {
    const response = await fetch(new URL('/v1/history/capabilities', historyOrigin()), {
      signal: AbortSignal.timeout(20_000)
    })
    expect(response.status).toBe(200)
    const capabilities = await response.json()
    expect(capabilities).toMatchObject({ version: 1, chainIds: expect.any(Array) })
    supported = new Set(capabilities.chainIds)
    expect(supported.size).toBeGreaterThan(0)
  })

  function supportedNetworks(networkMode) {
    return getEvmNetworkConfigs(networkMode).filter(network => supported.has(network.chainId))
  }

  test('probes native and token history on every supported released chain', async () => {
    const origin = historyOrigin()
    const health = await fetch(`${origin}/health`)
    expect(health.status).toBe(200)
    await expect(health.json()).resolves.toEqual({ ok: true })

    const networks = ['mainnet', 'testnet'].flatMap(supportedNetworks)
    const probes = networks.flatMap(network => HISTORY_KINDS.map(kind => ({ network, kind })))
    for (let offset = 0; offset < probes.length; offset += 3) {
      await Promise.all(
        probes
          .slice(offset, offset + 3)
          .map(({ network, kind }) => probeHistory(origin, kind, [network]))
      )
    }
  })

  for (const networkMode of ['mainnet', 'testnet']) {
    test(`probes multi-chain native and token history on ${networkMode}`, async () => {
      const networks = supportedNetworks(networkMode).slice(0, 2)
      expect(networks).toHaveLength(2)
      for (const kind of HISTORY_KINDS) {
        await probeHistory(historyOrigin(), kind, networks)
      }
    })
  }
})
